export const loadResourceBar = () => import('./ResourceBar').then(({ ResourceBar }) => ({ default: ResourceBar }));
export const loadDatasetChart = () => import('./ResultDatasetChart').then(({ ResultDatasetChart }) => ({ default: ResultDatasetChart }));

/** Start lazy module downloads while the model is writing its arguments. Rendering still requires a validated leaf. */
export function preloadResultCharts() {
  void Promise.allSettled([loadResourceBar(), loadDatasetChart()]);
}
