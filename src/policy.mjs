// Replays accept a finite set of fixture behaviors, never a patch or executable code.
export function parsePolicy(input) {
  if (input === undefined) return undefined;
  if (typeof input !== 'string' || !/^(dual|single)-(preserve|reset)$/.test(input)) {
    throw new Error('Invalid policy. Use <dual|single>-<preserve|reset>');
  }
  const [editor, profile] = input.split('-');
  return { editor, profile };
}

export function serializePolicy(policy) {
  if (policy === undefined) return '';
  const value = `${policy.editor}-${policy.profile}`;
  parsePolicy(value);
  return value;
}
