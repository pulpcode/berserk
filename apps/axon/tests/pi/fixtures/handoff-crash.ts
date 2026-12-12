import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { SessionService } from '../../../src/session/session-service.js';
import { fakeRuntime, testConfig } from '../fake-runtime.js';
import type { WorkActionInput } from '../../../src/contracts/index.js';
const [dataDir, boundary] = process.argv.slice(2);
const config = testConfig(dataDir, { seatId: 'test-seat', testSeats: [{id:'test-seat',name:'A'},{id:'seat-b',name:'B'}] });
const fake = await fakeRuntime(config, (_context, index) => {
  if (index === 0) return { tools: [{name:'work_item_action', arguments:{action:input}}] };
  throw new Error('Must terminate before next model attempt');
});
const lab = await SessionService.create(config, fake.runtime);
const input: WorkActionInput = {kind:'assign',payload:{inputPaths:[],assigneeSeatId:'seat-b',title:'中断边界',goal:'准确核对业务效果'}};
const commit = lab.collaboration!.commitAgent.bind(lab.collaboration!);
lab.collaboration!.commitAgent = async (...args) => {
  if (boundary === 'before') process.kill(process.pid, 'SIGKILL');
  const result = await commit(...args);
  process.kill(process.pid, 'SIGKILL');
  return result;
};
const session = await lab.createSession();
await lab.start(session.id, '分派给席位B').run(event => {
  if (event.type !== 'interaction.updated' || event.interaction.kind !== 'confirmation' || event.interaction.status !== 'pending') return;
  writeFileSync(join(dataDir,'probe.json'),JSON.stringify({sessionId:session.id,operationId:(event.interaction.action.payload.type === 'handoff' ? event.interaction.action.payload.handoff : undefined)!.operationId}));
  if (boundary === 'waiting') process.kill(process.pid, 'SIGKILL');
  lab.respondInteraction(session.id,event.interaction.interactionId,{requestId:event.requestId,kind:'confirmation',decision:'approve'});
});
throw new Error('Expected SIGKILL');
