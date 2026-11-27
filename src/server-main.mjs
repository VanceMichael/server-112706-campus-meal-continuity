import { buildSeededApp } from './seed.mjs';
import { createAppServer } from './http/server.mjs';

const archive = new URL('../data/meal-desk.json', import.meta.url);
const port = Number(process.env.PORT ?? 3000);

// 启动时按档案种子重建当日状态；时钟固定在档案业务日，便于演示接续全流程。
const { app, dayId } = await buildSeededApp(archive, {
  clock: () => `${dayId}T12:00`
});
const server = createAppServer(app);
server.listen(port, () => {
  console.log(JSON.stringify({
    service: 'campus-meal-continuity',
    dayId,
    port,
    roles: {
      school: 'tok-school',
      worker: 'tok-worker',
      station: 'tok-station',
      student: 'tok-student',
      volunteer: 'tok-volunteer'
    }
  }));
});
