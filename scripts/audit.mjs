// Read completed receipts without opening any worker state for writing.
import {readFile} from 'node:fs/promises';
import {readRunDirectory,runFile} from '../src/paths.mjs';
import {strict as assert} from 'node:assert';

if (!process.argv[2]) throw new Error('Pass a night run directory');
const root=readRunDirectory(process.argv[2]);
const load=async file=>readFile(runFile(root,file),'utf8');
function utc(raw) {
  const instant=new Date(raw);
  if (!Number.isFinite(instant.getTime()) || instant.toISOString()!==raw) {
    throw new Error('Invalid UTC timestamp in evidence');
  }
  return instant.toISOString();
}
const receipts=(await load('night.jsonl')).split('\n').slice(0,-1).map(line=>JSON.parse(line));
assert.ok(receipts.length,'No completed batches');
let current, longest=0, total=0, previousEnd=0, maxGap=0, incomplete=0, sessions=0;
for(const [index,r] of receipts.entries()){
  assert.equal(r.batchIndex,index,'Missing or duplicate batch');
  assert.equal(r.firstSeed,1+4*index);
  assert.equal(r.lastSeed,r.firstSeed+3);
  const batch='batch-'+index+'/';
  const events=(await load(batch+'audit.jsonl')).trimEnd().split('\n').map(line=>JSON.parse(line));
  const last=events.at(-1);
  assert.equal(last.type,'shift.completed');
  assert.equal(last.digest,r.digest);
  assert.deepEqual(JSON.parse(await load(batch+'receipt.json')),r);
  assert.equal(last.count,384);
  const ids=events.filter(e=>e.type==='case.completed').map(e=>e.caseId);
  assert.equal(ids.length,r.count);
  assert.equal(new Set(ids).size,r.count);
  const start=Date.parse(utc(events[0].timestamp)),end=Date.parse(utc(last.timestamp));
  assert.equal(r.count,384);
  assert.ok(Number.isSafeInteger(r.elapsedMs) && r.elapsedMs>0);
  utc(r.sessionStart);
  assert.ok(start<=end && end<=Date.parse(utc(r.at)));
  const gap=previousEnd?start-previousEnd:0;
  maxGap=Math.max(maxGap,gap);
  if (current?.session!==r.sessionStart || gap>60_000 || start<previousEnd ||
      events.some(e=>e.type==='shift.resumed')){
    sessions++;
    current={session:r.sessionStart,start,active:0};
  }
  current.active+=r.elapsedMs;
  longest=Math.max(longest,Math.min(current.active,end-current.start));
  previousEnd=end;
  total+=ids.length;
  if(r.reviewRecord?.incomplete)incomplete++;
}
console.log(JSON.stringify({
  from:utc(receipts[0].sessionStart), through:utc(receipts.at(-1).at), batches:receipts.length,
  total,segments:sessions,longestMinutes:Math.floor(longest/60000),
  largestGapSeconds:Math.round(maxGap/1000),incompleteReviews:incomplete,
  durationEvidence:longest>=21600000?'six-hour span observed':'less than six continuous hours'
},null,2));
