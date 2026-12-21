const TOTAL = "总计";
const OTHER = "未分类";
const OWNERSHIPS = ["直营店铺", "代理商店铺", "代运营店铺", "未归类"];
const SHAPES = ["平衡机", "蝶翼", "效率品", "通品"];
const ALL_COLUMNS = [TOTAL, ...SHAPES, OTHER];
const amountFormat = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 });
const percentFormat = new Intl.NumberFormat("zh-CN", { style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1 });
const formatAmount = (amount) => amountFormat.format(amount / 10000) + "万";
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
})[character]);
const normalize = (value) => String(value ?? "").normalize("NFKC").replace(/\s+/g, "");
const nameOrUnknown = (value) => String(value ?? "").trim() || "未标注";
const keyFor = (...parts) => JSON.stringify(parts);
const DIRECT_CUSTOMERS = new Set([
  "天猫优品一品多地",
  "方太等级机内购",
  "电子商务部销售中心",
  "电商业务内购中心",
  "八年员工内购",
].map(normalize));

export function resolveStoreOwnership(customer, sourceOwnership) {
  if (DIRECT_CUSTOMERS.has(normalize(customer))) return "直营店铺";
  return OWNERSHIPS.includes(sourceOwnership) ? sourceOwnership : "未归类";
}

export function storeOwnershipLookup(entries) {
  const byChannel = new Map();
  const byCustomer = new Map();

  function add(index, key, ownership) {
    if (!index.has(key)) index.set(key, new Set());
    index.get(key).add(ownership);
  }

  for (const [year, customer, channel, ownership] of entries) {
    if (!OWNERSHIPS.includes(ownership) || !normalize(customer)) continue;
    add(byChannel, keyFor(year, normalize(customer), normalize(channel)), ownership);
    add(byCustomer, keyFor(year, normalize(customer)), ownership);
  }

  return (row) => {
    const customer = normalize(row.store);
    const year = row.date.slice(0, 4);
    const matches = byChannel.get(keyFor(year, customer, normalize(row.channel)))
      ?? byCustomer.get(keyFor(year, customer));
    return resolveStoreOwnership(customer, matches?.size === 1 ? [...matches][0] : undefined);
  };
}

function bucket() {
  return Object.fromEntries(ALL_COLUMNS.map((column) => [column, { current: 0, prior: 0, rows: 0 }]));
}

function getOrCreate(index, key, create) {
  if (!index.has(key)) index.set(key, create());
  return index.get(key);
}

function addAmount(bucket, shape, period, amount) {
  for (const column of [TOTAL, shape]) {
    bucket[column][period] += amount;
    bucket[column].rows += 1;
  }
}

export function buildChannelMatrix(current, prior, ownershipOf) {
  const total = bucket();
  const businesses = new Map();
  const ownership = new Map(OWNERSHIPS.map((label) => [label, bucket()]));
  for (const [period, rows] of [["current", current], ["prior", prior]]) {
    for (const row of rows) {
      const business = nameOrUnknown(row.business);
      const channel = nameOrUnknown(row.channel);
      const rawShape = row.product?.shape;
      const shape = SHAPES.includes(rawShape) ? rawShape : OTHER;
      const amount = Number(row.amount) || 0;
      const group = getOrCreate(businesses, business, () => ({ name: business, subtotal: bucket(), channels: new Map() }));
      addAmount(total, shape, period, amount);
      addAmount(group.subtotal, shape, period, amount);
      addAmount(getOrCreate(group.channels, channel, bucket), shape, period, amount);
      if (period === "current" && ownershipOf) {
        addAmount(ownership.get(ownershipOf(row)), shape, period, amount);
      }
    }
  }
  const bySales = ([nameA, a], [nameB, b]) => b[TOTAL].current - a[TOTAL].current || b[TOTAL].prior - a[TOTAL].prior || nameA.localeCompare(nameB, "zh-CN");
  return {
    total, ownership,
    columns: total[OTHER].rows ? ALL_COLUMNS : ALL_COLUMNS.slice(0, -1),
    businesses: [...businesses.values()]
      .sort((a, b) => bySales([a.name, a.subtotal], [b.name, b.subtotal]))
      .map((group) => ({ ...group, channels: [...group.channels].sort(bySales) })),
  };
}

function valueCell(label, text, className = "") {
  return `<td><strong>${label}</strong><span class="${className}">${text}</span></td>`;
}

function salesCell({ current, prior }, hasPrior) {
  const yoy = hasPrior && prior > 0 ? current / prior - 1 : null;
  const label = yoy === null ? "—" : `${yoy > 0 ? "+" : ""}${percentFormat.format(yoy)}`;
  return valueCell(formatAmount(current), `(${label})`, yoy > 0 ? "positive" : yoy < 0 ? "negative" : "");
}

export function renderChannelMatrix({
  current, prior, ownershipOf, ownershipState, start, end, hasPrior, priorStart, priorEnd, collapsed,
  measure = "sales",
}) {
  const isIncome = measure === "income";
  const idPrefix = isIncome ? "income-matrix" : "matrix";
  const title = isIncome ? "收入形态矩阵" : "渠道形态矩阵";
  const amountLabel = isIncome ? "不含税收入" : "净销售额";
  const dataLabel = isIncome ? "收入" : "销售";
  const ownershipMethod = isIncome
    ? "收入取财务明细中的不含税金额，按审核月归集。店铺归属直接取各条收入的财务核算渠道。"
    : "销售取有效销售明细。按销售年份、客户名称和渠道匹配收入表的财务核算渠道。同年同名客户的归属唯一时，可跨渠道匹配。";
  const matrix = buildChannelMatrix(current, prior, ownershipOf);
  const columnHeaders = matrix.columns.map((column) => `<th scope="col">${column}</th>`).join("");
  const salesCells = (values) => matrix.columns.map((column) => salesCell(values[column], hasPrior)).join("");
  const periodText = hasPrior
    ? `本期 ${start} 至 ${end} · 同期 ${priorStart} 至 ${priorEnd}`
    : `本期 ${start} 至 ${end} · 无完整同期${dataLabel}数据`;

  const groups = matrix.businesses.map((group, index) => {
    const open = !collapsed.has(group.name);
    const id = `${idPrefix}-business-${index}`;
    const details = group.channels.map(([channel, values], row) => `<tr>
      ${row === 0 ? `<th scope="rowgroup" class="matrix-business" rowspan="${group.channels.length}">${escapeHtml(group.name)}</th>` : ""}
      <th scope="row">${escapeHtml(channel)}</th>${salesCells(values)}</tr>`).join("");
    return `<tbody id="${id}"${open ? "" : " hidden"}>${details}</tbody>
      <tbody><tr class="matrix-subtotal"><th scope="row" colspan="2"><button type="button" data-matrix-group="${escapeHtml(group.name)}" aria-expanded="${open}" aria-controls="${id}">${escapeHtml(group.name)}小计</button></th>${salesCells(group.subtotal)}</tr></tbody>`;
  }).join("");

  const ownershipRows = [...matrix.ownership].filter(([name, values]) => name !== "未归类" || values[TOTAL].rows).map(([name, values]) => `<tr>
    <th scope="row">${name}</th>${matrix.columns.map((column) => {
    const amount = values[column].current;
    const total = matrix.total[column].current;
    const label = total > 0 ? percentFormat.format(amount / total) : "—";
    return valueCell(formatAmount(amount), label, "matrix-share");
  }).join("")}</tr>`).join("");

  const ownershipTotals = matrix.columns.map((column) => {
    const amount = matrix.total[column].current;
    return valueCell(formatAmount(amount), amount > 0 ? percentFormat.format(1) : "—", "matrix-share");
  }).join("");
  const ownershipContent = ownershipOf
    ? `<div class="matrix-scroll" tabindex="0" role="region" aria-label="店铺归属${amountLabel}占比"><table class="channel-matrix matrix-ownership">
        <thead><tr><th scope="col">店铺归属</th>${columnHeaders}</tr></thead>
        <tbody>${ownershipRows}</tbody><tfoot><tr class="matrix-total"><th scope="row">合计</th>${ownershipTotals}</tr></tfoot></table></div>
       <p class="matrix-note">占比＝该类店铺在本列的${amountLabel} ÷ 本列全部${amountLabel}。直营含平台自营，代运营单列。归属不明确的${dataLabel}计入「未归类」。</p>
       <details class="matrix-method"><summary>店铺归属口径</summary><p>${ownershipMethod} 指定直营客户包括${escapeHtml([...DIRECT_CUSTOMERS].join("、"))}。代运营优先识别，带直营标记的归直营，代理商和分销商归代理商。金额含退货冲减，净额可能出现负数。</p></details>`
    : `<p class="matrix-note" role="status">${ownershipState === "failed" ? '店铺归属读取失败。<button type="button" data-matrix-retry>重试</button>' : ownershipState === "missing" ? "店铺归属快照尚未生成，请运行一键更新本地看板。" : "正在读取店铺归属…"} </p>`;
  return `<section class="panel matrix-panel" aria-labelledby="${idPrefix}-sales-title">
      <div class="matrix-heading"><h2 id="${idPrefix}-sales-title">${title}</h2><p>${periodText}</p></div>
      <div class="matrix-scroll" tabindex="0" role="region" aria-label="业务部与渠道分形态${amountLabel}">
        <table class="channel-matrix">
          <thead><tr><th scope="col">业务部</th><th scope="col">渠道</th>${columnHeaders}</tr></thead>
          <tbody><tr class="matrix-total"><th scope="row" colspan="2">总计</th>${salesCells(matrix.total)}</tr>
          ${groups ? "" : `<tr><td colspan="${matrix.columns.length + 2}">当前筛选范围没有${dataLabel}数据。</td></tr>`}</tbody>
          ${groups}
        </table>
      </div>
      <p class="matrix-note">单元格展示${amountLabel}与同比。同期${dataLabel}金额为零或负数时，同比显示「—」。</p>
    </section>
    <section class="panel matrix-panel" aria-labelledby="${idPrefix}-ownership-title">
      <div class="matrix-heading"><h2 id="${idPrefix}-ownership-title">店铺归属占比</h2></div>
      ${ownershipContent}
    </section>`;
}
