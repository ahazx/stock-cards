(() => {
  "use strict";

  const dataset = window.STOCK_DATA || { meta: {}, stocks: [] };
  const stocks = Array.isArray(dataset.stocks) ? dataset.stocks : [];
  const stockByCode = new Map(stocks.map((stock) => [stock.code, stock]));
  const STORAGE_KEY = "ashare-cards-progress-v1";
  const PAGE_SIZE = 50;
  const INTERVALS = [0, 1, 3, 7, 15, 30, 60];
  const $ = (id) => document.getElementById(id);

  let progress = loadProgress();
  let queue = [];
  let position = 0;
  let current = null;
  let flipped = false;
  let libraryPage = 1;
  let detailCode = null;
  let touchStartX = 0;
  let touchStartY = 0;
  let toastTimer = null;

  function localDate(date = new Date()) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function addDays(dateText, days) {
    const date = new Date(`${dateText}T12:00:00`);
    date.setDate(date.getDate() + days);
    return localDate(date);
  }

  function defaultProgress() {
    return { version: 1, items: {}, favorites: [], today: { date: localDate(), reviews: 0, known: 0 } };
  }

  function loadProgress() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (!saved || typeof saved !== "object") return defaultProgress();
      const merged = { ...defaultProgress(), ...saved };
      merged.items = saved.items && typeof saved.items === "object" ? saved.items : {};
      merged.favorites = Array.isArray(saved.favorites) ? saved.favorites : [];
      if (!merged.today || merged.today.date !== localDate()) {
        merged.today = { date: localDate(), reviews: 0, known: 0 };
      }
      return merged;
    } catch (error) {
      return defaultProgress();
    }
  }

  function saveProgress() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(progress));
    } catch (error) {
      showToast("浏览器存储空间不足，请先导出学习记录");
    }
    updateStats();
  }

  function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>'"]/g, (char) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;"
    })[char]);
  }

  function formatNumber(value, digits = 2) {
    return Number.isFinite(value) ? value.toFixed(digits) : "—";
  }

  function formatPercent(value) {
    if (!Number.isFinite(value)) return '<span class="flat">—</span>';
    const className = value > 0 ? "up" : value < 0 ? "down" : "flat";
    return `<span class="${className}">${value > 0 ? "+" : ""}${value.toFixed(2)}%</span>`;
  }

  function formatPercentText(value) {
    if (!Number.isFinite(value)) return "—";
    return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
  }

  function statusFor(code) {
    const item = progress.items[code];
    if (!item || !item.reviews) return "new";
    return item.box >= 2 ? "mastered" : "learning";
  }

  function statusLabel(code) {
    const status = statusFor(code);
    return status === "new" ? "未学习" : status === "mastered" ? "已掌握" : "学习中";
  }

  function showToast(message) {
    const toast = $("toast");
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), 1800);
  }

  function updateStats() {
    const mastered = stocks.filter((stock) => statusFor(stock.code) === "mastered").length;
    $("totalStocks").textContent = stocks.length.toLocaleString("zh-CN");
    $("leaderStocks").textContent = (dataset.meta.leader_count || stocks.filter((stock) => stock.leader_tags.length).length).toLocaleString("zh-CN");
    $("todayReviews").textContent = progress.today.reviews.toLocaleString("zh-CN");
    $("masteredStocks").textContent = mastered.toLocaleString("zh-CN");
    $("masteredRate").textContent = `全市场 ${stocks.length ? (mastered / stocks.length * 100).toFixed(1) : 0}%`;
  }

  function fillSelect(id, values) {
    const select = $(id);
    const first = select.options[0];
    select.innerHTML = "";
    select.appendChild(first);
    values.forEach(([value, count]) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = `${value} (${count})`;
      select.appendChild(option);
    });
  }

  function setupFilters() {
    const industries = new Map();
    const themes = new Map();
    stocks.forEach((stock) => {
      industries.set(stock.industry, (industries.get(stock.industry) || 0) + 1);
      stock.themes.forEach((theme) => themes.set(theme, (themes.get(theme) || 0) + 1));
    });
    const industryEntries = [...industries.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"));
    const themeEntries = [...themes.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "zh-CN"));
    ["studyIndustry", "libraryIndustry"].forEach((id) => fillSelect(id, industryEntries));
    ["studyTheme", "libraryTheme"].forEach((id) => fillSelect(id, themeEntries));
  }

  function studyFilters() {
    return {
      industry: $("studyIndustry").value,
      theme: $("studyTheme").value,
      market: $("studyMarket").value,
      leaderOnly: $("leaderOnly").checked,
      risingOnly: $("risingOnly").checked,
      favoriteOnly: $("favoriteOnly").checked
    };
  }

  function filteredStudyStocks() {
    const filters = studyFilters();
    return stocks.filter((stock) => {
      if (filters.industry && stock.industry !== filters.industry) return false;
      if (filters.theme && !stock.themes.includes(filters.theme)) return false;
      if (filters.market && stock.market !== filters.market) return false;
      if (filters.leaderOnly && !stock.leader_tags.length) return false;
      if (filters.risingOnly && !(stock.ret20 > 0)) return false;
      if (filters.favoriteOnly && !progress.favorites.includes(stock.code)) return false;
      return true;
    });
  }

  function shuffled(list) {
    const result = [...list];
    for (let index = result.length - 1; index > 0; index -= 1) {
      const target = Math.floor(Math.random() * (index + 1));
      [result[index], result[target]] = [result[target], result[index]];
    }
    return result;
  }

  function buildQueue(focusCode = null) {
    const mode = $("studyMode").value;
    const size = Number($("sessionSize").value);
    const today = localDate();
    let list = filteredStudyStocks();
    if (focusCode) {
      const focus = stockByCode.get(focusCode);
      list = focus ? [focus, ...list.filter((stock) => stock.code !== focusCode)] : list;
    } else if (mode === "random") {
      list = shuffled(list);
    } else if (mode === "review") {
      list.sort((a, b) => {
        const aItem = progress.items[a.code];
        const bItem = progress.items[b.code];
        const aDue = aItem?.due || "9999-12-31";
        const bDue = bItem?.due || "9999-12-31";
        const aReview = aItem && aItem.due <= today ? 0 : 1;
        const bReview = bItem && bItem.due <= today ? 0 : 1;
        return aReview - bReview || aDue.localeCompare(bDue) || b.priority - a.priority;
      });
    } else if (mode === "unseen") {
      list = list.filter((stock) => statusFor(stock.code) === "new").sort((a, b) => b.priority - a.priority);
    } else {
      const dueSet = new Set(list.filter((stock) => progress.items[stock.code]?.due <= today).map((stock) => stock.code));
      const unseenSet = new Set(list.filter((stock) => statusFor(stock.code) === "new" && !dueSet.has(stock.code)).map((stock) => stock.code));
      const due = list.filter((stock) => dueSet.has(stock.code));
      const unseen = list.filter((stock) => unseenSet.has(stock.code));
      const rest = list.filter((stock) => !dueSet.has(stock.code) && !unseenSet.has(stock.code));
      due.sort((a, b) => progress.items[a.code].due.localeCompare(progress.items[b.code].due));
      unseen.sort((a, b) => b.priority - a.priority);
      rest.sort((a, b) => b.priority - a.priority);
      list = [...due, ...unseen, ...rest];
    }
    queue = list.slice(0, size);
    position = 0;
    renderCurrentCard();
  }

  function sessionModeLabel() {
    const mode = $("studyMode").value;
    return { priority: "龙头优先", random: "随机抽卡", review: "到期复习", unseen: "新卡学习" }[mode] || "刷卡学习";
  }

  function renderCurrentCard() {
    current = queue[position] || null;
    flipped = false;
    $("stockCard").classList.remove("flipped");
    $("stockCard").classList.toggle("hidden", !current);
    $("emptyCard").classList.toggle("hidden", Boolean(current));
    $("flipBtn").classList.toggle("hidden", !current);
    $("gradeGroup").classList.toggle("hidden", !current);
    updateGradeButtons();

    const total = queue.length;
    $("sessionLabel").textContent = total ? sessionModeLabel() : "等待开始";
    $("sessionProgress").textContent = total ? `${Math.min(position + 1, total)} / ${total}` : "0 / 0";
    $("sessionBar").style.width = total ? `${position / total * 100}%` : "0%";
    renderUpcoming();

    if (!current) {
      const hasFilters = Object.values(studyFilters()).some(Boolean);
      $("emptyCard").querySelector("strong").textContent = position > 0 && total ? "本轮学习完成" : "当前筛选下没有卡片";
      $("emptyCard").querySelector("p").textContent = position > 0 && total ? "可以开始新一轮，系统会优先安排到期复习和未学股票。" : hasFilters ? "减少筛选条件后再试一次。" : "股票数据尚未加载，请先运行更新脚本。";
      return;
    }

    const stock = current;
    $("frontName").textContent = stock.name;
    $("frontCode").textContent = `${stock.market} ${stock.code}`;
    $("frontIndustry").textContent = stock.industry_path || stock.industry;
    $("frontLeaders").innerHTML = leaderTagsHTML(stock);
    $("backName").textContent = `${stock.name} ${stock.code}`;
    $("backCompany").textContent = stock.company || "公司全称暂缺";
    $("backBusiness").textContent = stock.business || stock.profile || "当前数据源未提供主营业务介绍。";
    $("businessKeywords").innerHTML = stock.business_keywords.map((keyword) => `<span class="keyword">${escapeHTML(keyword)}</span>`).join("");
    $("backThemes").innerHTML = stock.themes.length ? stock.themes.map((theme) => `<span class="tag theme">${escapeHTML(theme)}</span>`).join("") : '<span class="flat">暂无题材分类</span>';
    $("industryPath").textContent = [stock.industry_path, stock.region && `地区：${stock.region}`].filter(Boolean).join(" · ");
    renderReason(stock, $("reasonSection"), $("reasonLabel"), $("reasonSource"), $("backReason"));
    $("quoteGrid").innerHTML = quoteGridHTML(stock);
    $("backProfile").textContent = stock.profile || "当前数据源未提供公司简介。";
    $("stockSource").href = stock.source_url;
    updateFavoriteButtons();
  }

  function leaderTagsHTML(stock) {
    return stock.leader_tags.map((tag) => `<span class="tag leader">${escapeHTML(tag)}</span>`).join("");
  }

  function renderReason(stock, section, label, source, text) {
    section.classList.remove("event", "none");
    if (stock.reason.kind === "event") section.classList.add("event");
    if (stock.reason.kind === "none") section.classList.add("none");
    label.textContent = stock.reason.label;
    source.textContent = [stock.reason.source, stock.reason.date].filter(Boolean).join(" · ");
    text.textContent = stock.reason.text;
  }

  function quoteGridHTML(stock) {
    const items = [
      ["最新价", Number.isFinite(stock.price) ? `¥${stock.price.toFixed(2)}` : "—", ""],
      ["当日涨跌", formatPercentText(stock.day_change), stock.day_change > 0 ? "up" : stock.day_change < 0 ? "down" : "flat"],
      ["近 5 日", formatPercentText(stock.ret5), stock.ret5 > 0 ? "up" : stock.ret5 < 0 ? "down" : "flat"],
      ["近 20 日", formatPercentText(stock.ret20), stock.ret20 > 0 ? "up" : stock.ret20 < 0 ? "down" : "flat"],
      ["总市值", Number.isFinite(stock.market_cap) ? `${stock.market_cap.toFixed(0)} 亿` : "—", ""],
      ["当日成交额", Number.isFinite(stock.amount) ? `${stock.amount.toFixed(2)} 亿` : "—", ""],
      ["换手率", Number.isFinite(stock.turnover) ? `${stock.turnover.toFixed(2)}%` : "—", ""],
      ["PE / PB", `${formatNumber(stock.pe, 1)} / ${formatNumber(stock.pb, 2)}`, ""]
    ];
    return items.map(([label, value, className]) => `<div class="quote-item"><span>${label}</span><strong class="${className}">${value}</strong></div>`).join("");
  }

  function renderUpcoming() {
    const upcoming = queue.slice(position + 1, position + 6);
    $("upcomingList").innerHTML = upcoming.length ? upcoming.map((stock, index) => {
      const status = statusFor(stock.code);
      return `<div class="upcoming-item"><span class="upcoming-index">${String(index + 1).padStart(2, "0")}</span><div><div class="upcoming-name">${escapeHTML(stock.name)}</div><small>${escapeHTML(stock.industry)}</small></div><span class="status-pill ${status}" title="${statusLabel(stock.code)}"></span></div>`;
    }).join("") : '<p class="subtle-text">本轮没有其他卡片</p>';
  }

  function flipCard() {
    if (!current) return;
    flipped = !flipped;
    $("stockCard").classList.toggle("flipped", flipped);
    updateGradeButtons();
  }

  function updateGradeButtons() {
    document.querySelectorAll("[data-grade]").forEach((button) => { button.disabled = !flipped || !current; });
    $("flipBtn").innerHTML = flipped ? '返回正面 <kbd>Space</kbd>' : '显示答案 <kbd>Space</kbd>';
  }

  function gradeCard(grade) {
    if (!current || !flipped) return;
    const code = current.code;
    const previous = progress.items[code] || { box: 0, reviews: 0, known: 0 };
    let box;
    let days;
    if (grade === 0) {
      box = 0;
      days = 0;
    } else if (grade === 1) {
      box = Math.max(1, previous.box || 0);
      days = 1;
    } else {
      box = Math.min((previous.box || 0) + 1, INTERVALS.length - 1);
      days = INTERVALS[box];
    }
    progress.items[code] = {
      box,
      reviews: (previous.reviews || 0) + 1,
      known: (previous.known || 0) + (grade === 2 ? 1 : 0),
      last: localDate(),
      due: addDays(localDate(), days)
    };
    progress.today.reviews += 1;
    if (grade === 2) progress.today.known += 1;
    saveProgress();
    position += 1;
    renderCurrentCard();
  }

  function toggleFavorite(code = current?.code) {
    if (!code) return;
    const index = progress.favorites.indexOf(code);
    if (index >= 0) progress.favorites.splice(index, 1);
    else progress.favorites.push(code);
    saveProgress();
    updateFavoriteButtons();
    showToast(index >= 0 ? "已取消收藏" : "已加入收藏");
    if ($("libraryView").classList.contains("active")) renderLibrary();
  }

  function updateFavoriteButtons() {
    const active = current && progress.favorites.includes(current.code);
    [$("favoriteBtn"), $("favoriteBackBtn")].forEach((button) => {
      button.classList.toggle("active", Boolean(active));
      button.textContent = active ? "已收藏" : "收藏";
    });
    if (detailCode) $("detailFavorite").textContent = progress.favorites.includes(detailCode) ? "取消收藏" : "收藏";
  }

  function resetStudyFilters() {
    ["studyIndustry", "studyTheme", "studyMarket"].forEach((id) => { $(id).value = ""; });
    ["leaderOnly", "risingOnly", "favoriteOnly"].forEach((id) => { $(id).checked = false; });
    $("studyMode").value = "priority";
  }

  function switchView(view) {
    document.querySelectorAll(".view").forEach((element) => element.classList.remove("active"));
    document.querySelectorAll(".nav-btn").forEach((button) => button.classList.toggle("active", button.dataset.view === view));
    $(view === "study" ? "studyView" : "libraryView").classList.add("active");
    if (view === "library") renderLibrary();
  }

  function filteredLibraryStocks() {
    const query = $("librarySearch").value.trim().toLowerCase();
    const industry = $("libraryIndustry").value;
    const theme = $("libraryTheme").value;
    const status = $("libraryStatus").value;
    const leader = $("libraryLeader").checked;
    return stocks.filter((stock) => {
      if (industry && stock.industry !== industry) return false;
      if (theme && !stock.themes.includes(theme)) return false;
      if (leader && !stock.leader_tags.length) return false;
      if (status === "favorite" && !progress.favorites.includes(stock.code)) return false;
      if (status && status !== "favorite" && statusFor(stock.code) !== status) return false;
      if (query) {
        const haystack = [stock.name, stock.code, stock.company, stock.industry, stock.business, ...stock.themes].join(" ").toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });
  }

  function renderLibrary() {
    const list = filteredLibraryStocks();
    const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
    libraryPage = Math.min(libraryPage, pages);
    const start = (libraryPage - 1) * PAGE_SIZE;
    const pageItems = list.slice(start, start + PAGE_SIZE);
    $("libraryCount").textContent = `${list.length.toLocaleString("zh-CN")} 只`;
    $("pageInfo").textContent = `${libraryPage} / ${pages}`;
    $("prevPage").disabled = libraryPage <= 1;
    $("nextPage").disabled = libraryPage >= pages;
    $("stockTable").innerHTML = pageItems.length ? pageItems.map((stock) => {
      const status = statusFor(stock.code);
      return `<tr data-code="${stock.code}"><td><div class="stock-cell"><div><strong>${escapeHTML(stock.name)}</strong><code>${stock.market} ${stock.code}</code></div></div></td><td class="theme-cell"><span>${escapeHTML(stock.industry)}</span><small>${escapeHTML(stock.themes.slice(0, 3).join(" · ") || "暂无题材")}</small></td><td>${formatPercent(stock.ret20)}</td><td class="num">${Number.isFinite(stock.market_cap) ? stock.market_cap.toFixed(0) + " 亿" : "—"}</td><td><div class="mini-tags">${stock.leader_tags.map((tag) => `<span>${escapeHTML(tag)}</span>`).join("") || '<span class="flat">—</span>'}</div></td><td><span class="status-pill ${status}">${statusLabel(stock.code)}</span></td></tr>`;
    }).join("") : '<tr><td colspan="6" class="flat">没有匹配的股票</td></tr>';
  }

  function openDetail(code) {
    const stock = stockByCode.get(code);
    if (!stock) return;
    detailCode = code;
    $("detailTitle").textContent = `${stock.name} ${stock.code}`;
    $("detailSubtitle").textContent = `${stock.company || "公司全称暂缺"} · ${stock.industry}`;
    $("detailBody").innerHTML = `
      <section><h3>板块角色与题材</h3><div class="tag-row wrap">${leaderTagsHTML(stock)}${stock.themes.map((theme) => `<span class="tag theme">${escapeHTML(theme)}</span>`).join("")}</div><p>${escapeHTML(stock.industry_path || stock.industry)}</p></section>
      <section><h3>主营业务</h3><p>${escapeHTML(stock.business || stock.profile || "当前数据源未提供主营业务介绍。")}</p></section>
      <section><h3>${escapeHTML(stock.reason.label)}</h3><div class="detail-reason"><p>${escapeHTML(stock.reason.text)}</p></div><p>${escapeHTML([stock.reason.source, stock.reason.date].filter(Boolean).join(" · "))}</p></section>
      <section><div class="detail-quotes">${quoteGridHTML(stock)}</div></section>
      <section><h3>公司简介</h3><p>${escapeHTML(stock.profile || "当前数据源未提供公司简介。")}</p><a href="${escapeHTML(stock.source_url)}" target="_blank" rel="noopener">查看东方财富个股资料</a></section>`;
    updateFavoriteButtons();
    $("detailDialog").showModal();
  }

  function setupAbout() {
    const meta = dataset.meta;
    $("dataDate").textContent = meta.quote_date ? `行情 ${meta.quote_date} 收盘` : "暂无数据日期";
    $("generatedAt").textContent = meta.generated_at ? `生成时间：${meta.generated_at}；行情日期：${meta.quote_date}` : "尚未生成数据";
    $("coverageText").textContent = `原始名单 ${meta.source_total || 0} 只，剔除 ST/退市标记 ${meta.excluded_st || 0} 只、新股 ${meta.excluded_new || 0} 只，当前股票池 ${meta.count || stocks.length} 只；近 ${meta.reason_days || 0} 个自然日内有公开涨停归因的股票 ${meta.reason_event_count || 0} 只；有可用日K、能算出近 20 日涨跌的 ${meta.kline_coverage || 0} 只。`;
    const sourceURLs = {
      "新浪财经": "https://vip.stock.finance.sina.com.cn/mkt/",
      "东方财富F10": "https://emweb.securities.eastmoney.com/",
      "腾讯证券": "https://gu.qq.com/",
      "同花顺涨停揭秘": "https://data.10jqka.com.cn/mobile/limitup/v2/index.html"
    };
    $("sourceList").innerHTML = (meta.sources || []).map((source) => `<a class="source-item" href="${sourceURLs[source.name] || "#"}" target="_blank" rel="noopener"><strong>${escapeHTML(source.name)}</strong><span>${escapeHTML(source.usage)}</span></a>`).join("");
    $("referenceList").innerHTML = (meta.reference_projects || []).map((project) => `<a class="source-item" href="${escapeHTML(project.url)}" target="_blank" rel="noopener"><strong>${escapeHTML(project.name)}</strong><span>GitHub</span></a>`).join("");
  }

  function exportProgress() {
    const blob = new Blob([JSON.stringify(progress, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `识股学习记录-${localDate()}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  async function importProgress(file) {
    try {
      const imported = JSON.parse(await file.text());
      if (!imported || typeof imported.items !== "object" || !Array.isArray(imported.favorites)) throw new Error("invalid");
      progress = { ...defaultProgress(), ...imported };
      if (progress.today.date !== localDate()) progress.today = { date: localDate(), reviews: 0, known: 0 };
      saveProgress();
      buildQueue();
      renderLibrary();
      $("aboutDialog").close();
      showToast("学习记录已导入");
    } catch (error) {
      showToast("文件格式不正确，未修改现有记录");
    } finally {
      $("importProgress").value = "";
    }
  }

  function resetProgress() {
    if (!window.confirm("确定清空全部学习记录和收藏吗？建议先导出备份。")) return;
    progress = defaultProgress();
    saveProgress();
    buildQueue();
    renderLibrary();
    $("aboutDialog").close();
    showToast("学习记录已清空");
  }

  function bindEvents() {
    document.querySelectorAll(".nav-btn").forEach((button) => button.addEventListener("click", () => switchView(button.dataset.view)));
    $("openAbout").addEventListener("click", () => $("aboutDialog").showModal());
    document.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click", () => $(button.dataset.close).close()));
    document.querySelectorAll("dialog").forEach((dialog) => dialog.addEventListener("click", (event) => {
      if (event.target === dialog) {
        const rect = dialog.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
      }
    }));

    $("stockCard").addEventListener("click", (event) => {
      if (event.target.closest("button, a, summary")) return;
      flipCard();
    });
    $("flipBtn").addEventListener("click", flipCard);
    document.querySelectorAll("[data-grade]").forEach((button) => button.addEventListener("click", () => gradeCard(Number(button.dataset.grade))));
    [$("favoriteBtn"), $("favoriteBackBtn")].forEach((button) => button.addEventListener("click", (event) => { event.stopPropagation(); toggleFavorite(); }));
    $("startSession").addEventListener("click", () => buildQueue());
    $("resetFilters").addEventListener("click", () => { resetStudyFilters(); buildQueue(); });
    $("emptyReset").addEventListener("click", () => { resetStudyFilters(); buildQueue(); });

    $("stockCard").addEventListener("touchstart", (event) => {
      touchStartX = event.changedTouches[0].clientX;
      touchStartY = event.changedTouches[0].clientY;
    }, { passive: true });
    $("stockCard").addEventListener("touchend", (event) => {
      if (!flipped) return;
      const deltaX = event.changedTouches[0].clientX - touchStartX;
      const deltaY = event.changedTouches[0].clientY - touchStartY;
      if (Math.abs(deltaX) > 85 && Math.abs(deltaX) > Math.abs(deltaY) * 1.5) gradeCard(deltaX > 0 ? 2 : 0);
    }, { passive: true });

    ["librarySearch", "libraryIndustry", "libraryTheme", "libraryStatus", "libraryLeader"].forEach((id) => {
      const eventName = id === "librarySearch" ? "input" : "change";
      $(id).addEventListener(eventName, () => { libraryPage = 1; renderLibrary(); });
    });
    $("prevPage").addEventListener("click", () => { if (libraryPage > 1) { libraryPage -= 1; renderLibrary(); } });
    $("nextPage").addEventListener("click", () => { libraryPage += 1; renderLibrary(); });
    $("stockTable").addEventListener("click", (event) => {
      const row = event.target.closest("tr[data-code]");
      if (row) openDetail(row.dataset.code);
    });
    $("detailFavorite").addEventListener("click", () => toggleFavorite(detailCode));
    $("detailStudy").addEventListener("click", () => {
      const code = detailCode;
      $("detailDialog").close();
      switchView("study");
      buildQueue(code);
    });

    $("exportProgress").addEventListener("click", exportProgress);
    $("importProgressBtn").addEventListener("click", () => $("importProgress").click());
    $("importProgress").addEventListener("change", (event) => { if (event.target.files[0]) importProgress(event.target.files[0]); });
    $("resetProgress").addEventListener("click", resetProgress);

    document.addEventListener("keydown", (event) => {
      if (document.querySelector("dialog[open]") || event.target.matches("input, select, textarea")) return;
      if (!$("studyView").classList.contains("active")) return;
      if (event.code === "Space") { event.preventDefault(); flipCard(); }
      if (["1", "2", "3"].includes(event.key)) gradeCard(Number(event.key) - 1);
      if (event.key.toLowerCase() === "f") toggleFavorite();
    });
  }

  function init() {
    setupFilters();
    setupAbout();
    updateStats();
    bindEvents();
    buildQueue();
  }

  init();
})();
