import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { markReady } from './services/app';
import './styles/index.scss';

const root = document.getElementById('root');
if (!root) throw new Error('#root element missing');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Benchmark workloads only (`scripts/bench/measure.py workload`): the backend calls this after
// first paint when DEVLITE_BENCH_WORKLOAD is set. The workload is its own chunk; normal use never
// loads it.
(window as Window & { __devliteBench?: (spec: unknown) => void }).__devliteBench = (spec) => {
  void import('./bench/workload').then((m) => m.run(spec));
};

// Two frames: the first schedules layout, the second runs after paint.
requestAnimationFrame(() => requestAnimationFrame(() => void markReady()));
