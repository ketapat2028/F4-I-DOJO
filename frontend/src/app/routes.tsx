import { createBrowserRouter } from 'react-router';
import { PlayPage } from './pages/PlayPage';
import { EditPage } from './pages/EditPage';
import { DashboardPage } from './pages/DashboardPage';
import { ConvertPage } from './pages/ConvertPage';
import { TimerPage } from './pages/TimerPage';
import { GpioPage } from './pages/GpioPage';
import { PassPage } from './pages/PassPage';

// / = เกมตอบคำถาม · /timed = จับเวลา 5S BEFORE / AFTER (นาฬิกาจับเวลาล้วน ไม่มีคำถาม) · /gpio = เช็คสัญญาณ GPIO ของ Pi · /pass = หน้าเปล่า ส่ง pass ให้จอทันที
const routeConfig = [
  { path: '/',          Component: PlayPage },
  { path: '/timed',     Component: TimerPage },
  { path: '/editor',    Component: EditPage },
  { path: '/convert',   Component: ConvertPage },
  { path: '/gpio',      Component: GpioPage },
  { path: '/pass',      Component: PassPage },
  { path: '/dashboard', Component: DashboardPage },
];

export const router = createBrowserRouter(routeConfig, {
  basename: '/I-DOJO',
});
