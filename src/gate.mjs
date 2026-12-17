export async function checkGate({ project, sha, request = fetch }) {
  const timeout = 10000;

  const fetchWithTimeout = async (url) => {
    const controller = new AbortController();
    const id = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await request(url, { signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP error ${response.status}`);
      return await response.json();
    } finally {
      clearTimeout(id);
    }
  };

  try {
    const searchParams = new URLSearchParams({ project, branch: 'main', ps: '1' });
    const analysisData = await fetchWithTimeout(`https://sonarcloud.io/api/project_analyses/search?${searchParams.toString()}`);

    if (!analysisData.analyses || analysisData.analyses.length === 0) {
      return { project, sha, analysisId: null, status: 'PENDING', passed: false, conditions: [] };
    }

    const latest = analysisData.analyses[0];
    if (!latest.key || !/^[a-f0-9]{40}$/.test(sha) || latest.revision !== sha) {
      return { project, sha, analysisId: latest.key, status: 'PENDING', passed: false, conditions: [] };
    }

    const statusData = await fetchWithTimeout(`https://sonarcloud.io/api/qualitygates/project_status?analysisId=${encodeURIComponent(latest.key)}`);
    const status = statusData.projectStatus.status;

    return {
      project,
      sha,
      analysisId: latest.key,
      status,
      passed: status === 'OK',
      conditions: statusData.projectStatus.conditions || []
    };
  } catch {
    return { project, sha, analysisId: null, status: 'PENDING', passed: false, conditions: [] };
  }
}
