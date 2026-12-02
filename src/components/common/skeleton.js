export function renderSkeleton(ticker) {
  return `
    <section class="app-shell skeleton">
      <div class="topbar">
        <div class="topbar-inner">
          <h2>Individual Stock Analyzer</h2>
          <span>Loading ${ticker}</span>
        </div>
      </div>
      <div class="dashboard">
        <div class="notice">Retrieving live provider data and preparing dashboard...</div>
        <div class="skeleton-grid">
          <div class="card card-pad"><div class="pulse" style="width:70%"></div><br><div class="pulse" style="height:140px"></div></div>
          <div class="card card-pad"><div class="pulse" style="width:60%"></div><br><div class="pulse"></div><br><div class="pulse"></div></div>
          <div class="card card-pad"><div class="pulse" style="width:65%"></div><br><div class="pulse"></div><br><div class="pulse"></div><br><div class="pulse"></div></div>
        </div>
      </div>
    </section>
  `;
}
