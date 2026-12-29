(function () {
  "use strict";

  const STORAGE_KEY = "personal-finance.local.v1";
  const today = new Date();
  const todayString = toDateString(today);
  let localState = loadState();
  let state = emptyState();
  let dataMode = "checking";
  let firebaseService = null;
  let firebaseLoadPromise = null;
  let currentUser = null;
  let currentUid = null;
  let authGeneration = 0;
  let hasAuthenticatedUser = false;
  let editingTransactionId = "";
  let editingHoldingId = "";
  let editingCurrencyId = "";
  let editingLiabilityId = "";

  const titles = {
    overview: "資產總覽",
    transactions: "收支記錄",
    portfolio: "投資與外幣",
    assets: "現金與負債",
    installment: "分期試算"
  };
  const numberFormat = new Intl.NumberFormat("zh-TW", { maximumFractionDigits: 2 });
  const installmentFormat = new Intl.NumberFormat("zh-TW", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  function toDateString(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function createId() {
    return typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function emptyState() {
    return { transactions: [], holdings: [], currencies: [], liabilities: [], cashBalanceTwd: 0 };
  }

  function copyState(source) {
    const data = source || emptyState();
    return {
      ...emptyState(),
      ...data,
      transactions: Array.isArray(data.transactions) ? data.transactions : [],
      holdings: Array.isArray(data.holdings) ? data.holdings : [],
      currencies: Array.isArray(data.currencies) ? data.currencies : [],
      liabilities: Array.isArray(data.liabilities) ? data.liabilities : [],
      cashBalanceTwd: Number.isFinite(data.cashBalanceTwd) && data.cashBalanceTwd >= 0 ? data.cashBalanceTwd : 0
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return emptyState();
      return copyState(JSON.parse(raw));
    } catch (error) {
      window.addEventListener("DOMContentLoaded", () => showStatus(`無法讀取本機資料：${error.message}`, "error"), { once: true });
      return emptyState();
    }
  }

  function saveLocalState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      return true;
    } catch (error) {
      showStatus(`無法儲存資料至此瀏覽器：${error.message}`, "error");
      return false;
    }
  }

  function loadFirebaseService() {
    if (!firebaseLoadPromise) {
      firebaseLoadPromise = import("./firebase-service.js").then((service) => {
        firebaseService = service;
        return service;
      }).catch((error) => {
        firebaseLoadPromise = null;
        throw error;
      });
    }
    return firebaseLoadPromise;
  }

  function setAccountUi(mode) {
    const states = {
      checking: ["account-checking"],
      local: ["account-local"],
      cloud: ["account-cloud"],
      "cloud-error": ["account-cloud"],
      "signed-out": ["account-signed-out"]
    };
    ["account-checking", "account-local", "account-cloud", "account-signed-out"].forEach((id) => {
      document.getElementById(id).hidden = !(states[mode] || []).includes(id);
    });

    const workspace = document.getElementById("finance-workspace");
    const canShowData = mode === "local" || mode === "cloud";
    workspace.hidden = !canShowData;
    const privacyNote = document.getElementById("privacy-note");
    if (mode === "local") {
      privacyNote.innerHTML = "<strong>本機測試模式</strong>　資料僅保存在此瀏覽器。登入雲端不會自動匯入或覆寫本機資料。";
      document.getElementById("auth-status").textContent = "目前使用本機資料；登入 Google 不會自動匯入本機測試資料。";
    } else if (mode === "cloud") {
      privacyNote.innerHTML = "<strong>個人雲端資料</strong>　資料存放於此 Google 帳號專屬的 Firestore 路徑。";
      document.getElementById("auth-status").textContent = "已載入目前登入帳號的財務資料。";
    } else if (mode === "signed-out") {
      document.getElementById("auth-status").textContent = "已登出；前一帳號的雲端資料已從畫面及記憶體清除。";
    } else if (mode === "cloud-error") {
      document.getElementById("auth-status").textContent = "雲端資料載入失敗，財務資料已保持隱藏；請重新載入或登出。";
    } else {
      document.getElementById("auth-status").textContent = "正在安全地確認登入狀態。";
    }
    const signedInName = currentUser && (currentUser.displayName || currentUser.email)
      ? currentUser.displayName || currentUser.email
      : "";
    setText("signed-in-user", signedInName);
    document.getElementById("retry-cloud-load").hidden = mode !== "cloud-error";
    document.getElementById("import-local-button").hidden = mode !== "cloud";
  }

  function activateLocalMode() {
    localState = loadState();
    state = copyState(localState);
    dataMode = "local";
    currentUser = null;
    currentUid = null;
    setAccountUi(dataMode);
    render();
  }

  async function handleAuthState(user) {
    const generation = ++authGeneration;
    if (!user) {
      currentUser = null;
      currentUid = null;
      state = emptyState();
      if (hasAuthenticatedUser) {
        dataMode = "signed-out";
      } else {
        localState = loadState();
        state = copyState(localState);
        dataMode = "local";
      }
      setAccountUi(dataMode);
      if (dataMode === "local") render();
      return;
    }

    hasAuthenticatedUser = true;
    currentUser = user;
    currentUid = user.uid;
    state = emptyState();
    dataMode = "checking";
    setAccountUi(dataMode);
    try {
      const service = await loadFirebaseService();
      const cloudState = await service.loadUserData(user.uid);
      if (generation !== authGeneration || currentUid !== user.uid) return;
      state = copyState(cloudState);
      dataMode = "cloud";
      setAccountUi(dataMode);
      render();
    } catch (error) {
      if (generation !== authGeneration || currentUid !== user.uid) return;
      state = emptyState();
      dataMode = "cloud-error";
      setAccountUi(dataMode);
      showStatus(`無法載入此帳號的雲端資料：${error.message}`, "error");
    }
  }

  async function initializeAuthentication() {
    try {
      const service = await loadFirebaseService();
      service.observeAuthState(
        (user) => { void handleAuthState(user); },
        (error) => {
          authGeneration += 1;
          currentUser = null;
          currentUid = null;
          state = emptyState();
          dataMode = hasAuthenticatedUser ? "signed-out" : "local";
          if (dataMode === "local") {
            localState = loadState();
            state = copyState(localState);
            render();
          }
          setAccountUi(dataMode);
          showStatus(`無法確認 Firebase 登入狀態：${error.message}`, "error");
        }
      );
    } catch (error) {
      localState = loadState();
      state = copyState(localState);
      dataMode = "local";
      setAccountUi(dataMode);
      render();
      showStatus(`Firebase 尚未連線，本機資料仍可使用：${error.message}`, "error");
    }
  }

  async function beginGoogleSignIn() {
    state = emptyState();
    dataMode = "checking";
    setAccountUi(dataMode);
    try {
      const service = await loadFirebaseService();
      await service.signInWithGoogle();
    } catch (error) {
      if (!currentUser) activateLocalMode();
      showStatus(`Google 登入失敗：${error.message}`, "error");
    }
  }

  async function endGoogleSignIn() {
    const previousUser = currentUser;
    authGeneration += 1;
    state = emptyState();
    dataMode = "checking";
    setAccountUi(dataMode);
    try {
      const service = await loadFirebaseService();
      await service.signOutCurrentUser();
    } catch (error) {
      if (previousUser) await handleAuthState(previousUser);
      showStatus(`登出失敗：${error.message}`, "error");
    }
  }

  function downloadLocalBackup() {
    const snapshot = loadState();
    const backup = {
      format: "personal-finance-local-backup",
      version: 1,
      exportedAt: new Date().toISOString(),
      data: snapshot
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `personal-finance-backup-${todayString}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    showStatus("本機資料備份已下載；雲端資料未包含在此檔案中。", "success");
  }

  async function importLocalDataToCloud() {
    if (dataMode !== "cloud" || !currentUid || !firebaseService) {
      showStatus("請先登入並完成雲端資料載入，再匯入本機資料。", "error");
      return;
    }
    const source = loadState();
    const summary = [
      `收支 ${source.transactions.length} 筆`,
      `股票 ${source.holdings.length} 筆`,
      `外幣 ${source.currencies.length} 筆`,
      `負債 ${source.liabilities.length} 筆`,
      `現金／存款 NT$${numberFormat.format(source.cashBalanceTwd)}`
    ].join("、");
    const confirmed = window.confirm(
      `即將將本機備份匯入目前登入的雲端帳號：${summary}。\n` +
      "匯入只新增不存在的記錄；相同 ID 或已設定的雲端現金餘額會略過，不會覆寫或清除任何資料。\n" +
      "本機資料保持不變。是否繼續？"
    );
    if (!confirmed) return;

    const uid = currentUid;
    dataMode = "checking";
    setAccountUi(dataMode);
    try {
      const result = await firebaseService.importLocalData(uid, currentUser, source);
      if (currentUid !== uid) return;
      state = copyState(await firebaseService.loadUserData(uid));
      dataMode = "cloud";
      setAccountUi(dataMode);
      render();
      const cashMessage = result.cashImported ? "現金餘額已匯入" : "雲端現金餘額已存在，未覆寫";
      const message = `匯入完成：新增 ${result.imported} 筆、略過 ${result.skipped} 筆、失敗 ${result.failed} 筆；${cashMessage}。`;
      showStatus(result.failed ? `${message}${result.errors ? ` ${result.errors[0]}` : ""}` : message, result.failed ? "error" : "success");
    } catch (error) {
      if (currentUid === uid) {
        state = emptyState();
        dataMode = "cloud-error";
        setAccountUi(dataMode);
        showStatus(`匯入失敗；本機資料未變更：${error.message}`, "error");
      }
    }
  }

  function showStatus(message, kind) {
    const element = document.getElementById("status-message");
    element.textContent = message;
    element.className = `status-message ${kind || "info"}`;
    element.hidden = false;
    window.clearTimeout(showStatus.timer);
    showStatus.timer = window.setTimeout(() => { element.hidden = true; }, 5000);
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    })[character]);
  }

  function formatTwd(value) {
    return `NT$${numberFormat.format(Number.isFinite(value) ? value : 0)}`;
  }

  function formatInstallmentTwd(value) {
    return `NT$${installmentFormat.format(Number.isFinite(value) ? value : 0)}`;
  }

  function formatCurrency(value, currency) {
    try {
      return new Intl.NumberFormat("zh-TW", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
    } catch (_) {
      return `${Number(value).toLocaleString("zh-TW", { maximumFractionDigits: 2 })} ${currency}`;
    }
  }

  function setText(id, text) {
    const element = document.getElementById(id);
    if (element) element.textContent = text;
  }

  function currentRate(currencyCode) {
    if (currencyCode === "TWD") return 1;
    const entry = state.currencies.find((item) => item.currency === currencyCode);
    return entry ? entry.rateToTwd : null;
  }

  function getNetWorth() {
    const holdings = state.holdings.map((holding) => {
      const calculated = Finance.calculateHolding(holding, currentRate(holding.currency));
      return { ...holding, ...calculated };
    });
    return { holdings, ...Finance.calculateNetWorth(state.cashBalanceTwd, holdings, state.currencies, state.liabilities) };
  }

  function categoryChart(containerId, categories, kind) {
    const element = document.getElementById(containerId);
    if (!categories.length) {
      element.innerHTML = '<div class="chart-empty">此期間尚無記錄</div>';
      return;
    }
    const max = categories[0].amount || 1;
    element.innerHTML = categories.map((item) => `
      <div class="bar-row">
        <span class="bar-label" title="${escapeHtml(item.category)}">${escapeHtml(item.category)}</span>
        <div class="bar-track" aria-label="${escapeHtml(item.category)} ${formatTwd(item.amount)}">
          <div class="bar-fill ${kind === "expense" ? "expense-fill" : ""}" style="width:${Math.max(2, item.amount / max * 100)}%"></div>
        </div>
        <span class="bar-value">${formatTwd(item.amount)}</span>
      </div>`).join("");
  }

  function renderReport() {
    const from = document.getElementById("report-from").value;
    const to = document.getElementById("report-to").value;
    const report = Finance.getReport(state.transactions, from, to);
    setText("report-income", formatTwd(report.income));
    setText("report-expense", formatTwd(report.expense));
    setText("report-balance", formatTwd(report.balance));
    categoryChart("income-chart", report.incomeCategories, "income");
    categoryChart("expense-chart", report.expenseCategories, "expense");
  }

  function renderAssetChart(net) {
    const parts = [
      { key: "cash", label: "現金／存款", value: net.cashBalanceTwd, color: "cash" },
      { key: "stock", label: "股票市值", value: net.stockValueTwd, color: "stock" },
      { key: "fx", label: "外幣部位", value: net.foreignValueTwd, color: "fx" }
    ];
    const total = parts.reduce((value, part) => value + part.value, 0);
    document.getElementById("asset-chart").innerHTML = total > 0
      ? parts.filter((part) => part.value > 0).map((part) =>
        `<span class="asset-segment ${part.color}" style="width:${part.value / total * 100}%" title="${part.label} ${formatTwd(part.value)}"></span>`
      ).join("")
      : "";
    document.getElementById("asset-legend").innerHTML = parts.map((part) => `
      <div class="asset-legend-row">
        <span class="asset-legend-label"><i class="${part.color}"></i>${part.label}</span>
        <strong>${formatTwd(part.value)}</strong>
      </div>`).join("");
    setText("allocation-total", formatTwd(net.totalAssets));
  }

  function renderRecent() {
    const recent = [...state.transactions].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
    document.getElementById("recent-transactions").innerHTML = recent.length
      ? recent.map((item) => `
        <tr>
          <td>${escapeHtml(item.date)}</td>
          <td class="transaction-title">${escapeHtml(item.note || item.category)}</td>
          <td>${escapeHtml(item.category)}</td>
          <td class="amount-cell ${item.type === "income" ? "positive" : "negative"}">${item.type === "income" ? "+" : "−"}${formatTwd(item.amount)}</td>
        </tr>`).join("")
      : '<tr><td class="empty-row" colspan="4">還沒有收支記錄</td></tr>';
  }

  function renderTransactions() {
    const type = document.getElementById("transaction-type-filter").value;
    const from = document.getElementById("transaction-from").value;
    const to = document.getElementById("transaction-to").value;
    const filtered = [...state.transactions]
      .filter((item) => type === "all" || item.type === type)
      .filter((item) => (!from || item.date >= from) && (!to || item.date <= to))
      .sort((a, b) => b.date.localeCompare(a.date));
    setText("transaction-count", `共 ${filtered.length} 筆`);
    document.getElementById("transactions-table").innerHTML = filtered.length
      ? filtered.map((item) => `
        <tr>
          <td>${escapeHtml(item.date)}</td>
          <td><span class="type-pill ${item.type === "expense" ? "expense" : ""}">${item.type === "income" ? "收入" : "支出"}</span></td>
          <td><span class="transaction-title">${escapeHtml(item.category)}</span></td>
          <td>${escapeHtml(item.note || "—")}</td>
          <td class="amount-cell ${item.type === "income" ? "positive" : "negative"}">${item.type === "income" ? "+" : "−"}${formatTwd(item.amount)}</td>
          <td class="action-cell"><span class="row-actions"><button class="row-action" type="button" data-action="edit-transaction" data-id="${escapeHtml(item.id)}">編輯</button><button class="row-action" type="button" data-action="delete-transaction" data-id="${escapeHtml(item.id)}">刪除</button></span></td>
        </tr>`).join("")
      : '<tr><td class="empty-row" colspan="6">沒有符合條件的記錄</td></tr>';
  }

  function renderHoldings(net) {
    document.getElementById("holdings-table").innerHTML = net.holdings.length
      ? net.holdings.map((item) => {
        const valued = item.marketValueTwd !== null;
        const value = valued ? formatTwd(item.marketValueTwd) : "缺少匯率";
        const gain = valued ? item.profitLoss * (item.currency === "TWD" ? 1 : currentRate(item.currency)) : null;
        return `
          <tr>
            <td><span class="transaction-title">${escapeHtml(item.symbol)}</span><div class="table-subtitle">${escapeHtml(item.currency)}</div></td>
            <td>${Number(item.quantity).toLocaleString("zh-TW", { maximumFractionDigits: 6 })}</td>
            <td>${formatCurrency(item.averageCost, item.currency)}<div class="table-subtitle">成本</div></td>
            <td>${formatCurrency(item.currentPrice, item.currency)}<div class="table-subtitle">更新 ${escapeHtml(item.priceUpdatedAt)}</div></td>
            <td class="amount-cell">${value}</td>
            <td class="amount-cell ${gain > 0 ? "positive" : gain < 0 ? "negative" : ""}">${valued ? formatTwd(gain) : "—"}</td>
            <td class="action-cell"><span class="row-actions"><button class="row-action" type="button" data-action="edit-holding" data-id="${escapeHtml(item.id)}">編輯</button><button class="row-action" type="button" data-action="delete-holding" data-id="${escapeHtml(item.id)}">刪除</button></span></td>
          </tr>`;
      }).join("")
      : '<tr><td class="empty-row" colspan="7">尚未新增股票持倉</td></tr>';
    if (net.holdings.some((item) => item.marketValueTwd === null)) {
      showStatus("部分股票缺少該幣別匯率，未計入新臺幣股票市值；請先新增該幣別匯率。", "info");
    }
  }

  function renderCurrencies() {
    document.getElementById("currencies-table").innerHTML = state.currencies.length
      ? state.currencies.map((item) => `
        <tr>
          <td class="transaction-title">${escapeHtml(item.currency)}</td>
          <td>${Number(item.amount).toLocaleString("zh-TW", { maximumFractionDigits: 4 })} ${escapeHtml(item.currency)}</td>
          <td>1 ${escapeHtml(item.currency)} = ${Number(item.rateToTwd).toLocaleString("zh-TW", { maximumFractionDigits: 6 })} TWD</td>
          <td>${escapeHtml(item.rateUpdatedAt)}</td>
          <td class="amount-cell">${formatTwd(item.amount * item.rateToTwd)}</td>
          <td class="action-cell"><span class="row-actions"><button class="row-action" type="button" data-action="edit-currency" data-id="${escapeHtml(item.id)}">編輯</button><button class="row-action" type="button" data-action="delete-currency" data-id="${escapeHtml(item.id)}">刪除</button></span></td>
        </tr>`).join("")
      : '<tr><td class="empty-row" colspan="6">尚未新增外幣部位</td></tr>';
  }

  function renderLiabilities() {
    document.getElementById("liabilities-table").innerHTML = state.liabilities.length
      ? state.liabilities.map((item) => `
        <tr><td class="transaction-title">${escapeHtml(item.name)}</td><td class="amount-cell">${formatTwd(item.balanceTwd)}</td><td>${escapeHtml(item.updatedAt)}</td>
          <td class="action-cell"><span class="row-actions"><button class="row-action" type="button" data-action="edit-liability" data-id="${escapeHtml(item.id)}">編輯</button><button class="row-action" type="button" data-action="delete-liability" data-id="${escapeHtml(item.id)}">刪除</button></span></td></tr>`).join("")
      : '<tr><td class="empty-row" colspan="4">尚未新增負債</td></tr>';
  }

  function render() {
    const net = getNetWorth();
    setText("overview-net-worth", formatTwd(net.netWorth));
    setText("overview-assets", formatTwd(net.totalAssets));
    setText("overview-liabilities", formatTwd(net.totalLiabilities));
    setText("cash-summary", formatTwd(net.cashBalanceTwd));
    setText("liability-summary", formatTwd(net.totalLiabilities));
    setText("net-summary", formatTwd(net.netWorth));
    const cashInput = document.getElementById("cash-balance-input");
    if (cashInput) cashInput.value = state.cashBalanceTwd;
    setText("portfolio-stock-total", formatTwd(net.stockValueTwd));
    setText("portfolio-fx-total", formatTwd(net.foreignValueTwd));
    setText("portfolio-gain-loss", formatTwd(net.holdings.reduce((total, item) => {
      const rate = item.currency === "TWD" ? 1 : currentRate(item.currency);
      return total + (rate === null ? 0 : item.profitLoss * rate);
    }, 0)));
    renderReport();
    renderAssetChart(net);
    renderRecent();
    renderTransactions();
    renderHoldings(net);
    renderCurrencies();
    renderLiabilities();

    const firstOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);
    const monthReport = Finance.getReport(state.transactions, toDateString(firstOfMonth), todayString);
    setText("overview-cashflow", formatTwd(monthReport.balance));
    setText("overview-period-label", `${today.getFullYear()} 年 ${today.getMonth() + 1} 月收支差額`);
  }

  function switchView(name) {
    const validName = titles[name] ? name : "overview";
    document.querySelectorAll(".view-panel").forEach((panel) => {
      const active = panel.id === `view-${validName}`;
      panel.classList.toggle("active", active);
      panel.hidden = !active;
    });
    document.querySelectorAll(".nav-link").forEach((button) => {
      button.classList.toggle("active", button.dataset.view === validName);
    });
    setText("page-title", titles[validName]);
  }

  function showForm(formId, item, formTitleId, title) {
    const form = document.getElementById(formId);
    form.reset();
    form.elements.id.value = item ? item.id : "";
    if (item) {
      Object.entries(item).forEach(([key, value]) => {
        if (form.elements[key]) form.elements[key].value = value;
      });
    }
    form.hidden = false;
    setText(formTitleId, title);
    const dateInput = form.querySelector('input[type="date"]');
    if (dateInput && !item && !dateInput.value) dateInput.value = todayString;
    form.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  function closeForm(formId) {
    const form = document.getElementById(formId);
    form.reset();
    form.hidden = true;
    if (form.elements.id) form.elements.id.value = "";
    if (formId === "transaction-form") editingTransactionId = "";
    if (formId === "holding-form") editingHoldingId = "";
    if (formId === "currency-form") editingCurrencyId = "";
    if (formId === "liability-form") editingLiabilityId = "";
  }

  function readNumber(form, name) {
    return Number(form.elements[name].value);
  }

  function upsert(collection, item, id) {
    if (id) {
      const index = state[collection].findIndex((entry) => entry.id === id);
      if (index < 0) throw new Error("找不到要更新的記錄，請重新載入資料後再試。");
      state[collection][index] = { ...state[collection][index], ...item, id };
      return id;
    }
    const newId = createId();
    state[collection].push({ ...item, id: newId });
    return newId;
  }

  async function commitRecord(collection, item, id, successMessage) {
    if (dataMode === "local") {
      const previousState = copyState(state);
      upsert(collection, item, id);
      if (!saveLocalState()) {
        state = previousState;
        localState = copyState(previousState);
        render();
        return false;
      }
      localState = copyState(state);
    } else if (dataMode === "cloud" && currentUid) {
      const uid = currentUid;
      const cloudCollection = collection === "currencies" ? "currencies" : collection;
      const savedId = await firebaseService.saveRecord(uid, cloudCollection, item, id);
      if (uid !== currentUid || dataMode !== "cloud") return false;
      upsert(collection, item, savedId);
    } else {
      throw new Error("目前資料尚未載入完成，請稍後再試。");
    }
    render();
    showStatus(successMessage, "success");
    return true;
  }

  async function handleTransactionSubmit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const item = {
      type: form.elements.type.value,
      date: form.elements.date.value,
      amount: readNumber(form, "amount"),
      category: form.elements.category.value.trim(),
      note: form.elements.note.value.trim()
    };
    if (!item.date || !item.category || !Number.isFinite(item.amount) || item.amount <= 0) {
      showStatus("請填寫日期、分類，並輸入大於零的有效金額。", "error");
      return;
    }
    const wasEditing = Boolean(editingTransactionId);
    try {
      const saved = await commitRecord("transactions", item, editingTransactionId, wasEditing ? "收支記錄已更新。" : "收支記錄已新增。");
      if (saved) closeForm("transaction-form");
    } catch (error) {
      showStatus(`收支記錄儲存失敗：${error.message}`, "error");
    }
  }

  async function handleHoldingSubmit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const currency = form.elements.currency.value.trim().toUpperCase();
    if (!/^[A-Z]{3,8}$/.test(currency)) {
      showStatus("計價幣別須為 3 至 8 個英文字母。", "error");
      return;
    }
    if (currency !== "TWD" && currentRate(currency) === null) {
      showStatus(`尚未建立 ${currency} 的外幣匯率，請先新增該幣別匯率再建立持倉。`, "error");
      return;
    }
    const item = {
      symbol: form.elements.symbol.value.trim(),
      currency,
      quantity: readNumber(form, "quantity"),
      averageCost: readNumber(form, "averageCost"),
      currentPrice: readNumber(form, "currentPrice"),
      priceUpdatedAt: form.elements.priceUpdatedAt.value
    };
    if (!item.symbol || !item.priceUpdatedAt || !Number.isFinite(item.quantity) || item.quantity <= 0 ||
        !Number.isFinite(item.averageCost) || item.averageCost < 0 ||
        !Number.isFinite(item.currentPrice) || item.currentPrice < 0) {
      showStatus("請確認股票名稱、價格更新日期及數值皆有效。", "error");
      return;
    }
    const wasEditing = Boolean(editingHoldingId);
    try {
      const saved = await commitRecord("holdings", item, editingHoldingId, wasEditing ? "股票持倉已更新。" : "股票持倉已新增。");
      if (saved) closeForm("holding-form");
    } catch (error) {
      showStatus(`股票持倉儲存失敗：${error.message}`, "error");
    }
  }

  async function handleCurrencySubmit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const currency = form.elements.currency.value.trim().toUpperCase();
    const item = {
      currency,
      amount: readNumber(form, "amount"),
      rateToTwd: readNumber(form, "rateToTwd"),
      rateUpdatedAt: form.elements.rateUpdatedAt.value
    };
    const duplicate = state.currencies.find((entry) => entry.currency === currency && entry.id !== editingCurrencyId);
    if (!/^[A-Z]{3,8}$/.test(currency) || duplicate) {
      showStatus("幣別代碼須為 3 至 8 個英文字母，且不可重複。", "error");
      return;
    }
    const originalCurrency = state.currencies.find((entry) => entry.id === editingCurrencyId);
    if (originalCurrency && originalCurrency.currency !== currency &&
        state.holdings.some((holding) => holding.currency === originalCurrency.currency)) {
      showStatus("此幣別仍用於股票持倉，請先編輯或刪除相關持倉後再更改幣別代碼。", "error");
      return;
    }
    if (!item.rateUpdatedAt || !Number.isFinite(item.amount) || item.amount < 0 ||
        !Number.isFinite(item.rateToTwd) || item.rateToTwd <= 0) {
      showStatus("請確認更新日期、持有金額及匯率有效（匯率須大於零）。", "error");
      return;
    }
    const wasEditing = Boolean(editingCurrencyId);
    try {
      const saved = await commitRecord("currencies", item, editingCurrencyId, wasEditing ? "外幣資料已更新。" : "外幣資料已新增。");
      if (saved) closeForm("currency-form");
    } catch (error) {
      showStatus(`外幣資料儲存失敗：${error.message}`, "error");
    }
  }

  async function handleLiabilitySubmit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const item = { name: form.elements.name.value.trim(), balanceTwd: readNumber(form, "balanceTwd"), updatedAt: todayString };
    if (!item.name || !Number.isFinite(item.balanceTwd) || item.balanceTwd < 0) {
      showStatus("請輸入負債名稱及大於或等於零的有效餘額。", "error");
      return;
    }
    const wasEditing = Boolean(editingLiabilityId);
    try {
      const saved = await commitRecord("liabilities", item, editingLiabilityId, wasEditing ? "負債餘額已更新。" : "負債已新增。");
      if (saved) closeForm("liability-form");
    } catch (error) {
      showStatus(`負債儲存失敗：${error.message}`, "error");
    }
  }

  async function deleteEntry(collection, id, label) {
    if (!window.confirm(`確定刪除此${label}？此操作無法復原。`)) return;
    const previousState = copyState(state);
    try {
      if (dataMode === "cloud" && currentUid) {
        const uid = currentUid;
        await firebaseService.deleteRecord(uid, collection === "currencies" ? "currencies" : collection, id);
        if (uid !== currentUid || dataMode !== "cloud") return;
      } else if (dataMode !== "local") {
        throw new Error("目前資料尚未載入完成，請稍後再試。");
      }
      state[collection] = state[collection].filter((item) => item.id !== id);
      if (dataMode === "local") {
        if (!saveLocalState()) {
          state = previousState;
          localState = copyState(previousState);
          render();
          return;
        }
        localState = copyState(state);
      }
      render();
      showStatus(`${label}已刪除。`, "success");
    } catch (error) {
      showStatus(`${label}刪除失敗：${error.message}`, "error");
    }
  }

  function handleRowAction(action, id) {
    if (action === "edit-transaction") {
      const item = state.transactions.find((entry) => entry.id === id);
      if (!item) return;
      editingTransactionId = id;
      switchView("transactions");
      showForm("transaction-form", item, "transaction-form-title", "編輯收支");
    } else if (action === "delete-transaction") {
      deleteEntry("transactions", id, "收支記錄");
    } else if (action === "edit-holding") {
      const item = state.holdings.find((entry) => entry.id === id);
      if (!item) return;
      editingHoldingId = id;
      switchView("portfolio");
      showForm("holding-form", item, "holding-form-title", "編輯股票持倉");
    } else if (action === "delete-holding") {
      deleteEntry("holdings", id, "股票持倉");
    } else if (action === "edit-currency") {
      const item = state.currencies.find((entry) => entry.id === id);
      if (!item) return;
      editingCurrencyId = id;
      switchView("portfolio");
      showForm("currency-form", item, "currency-form-title", "編輯外幣資料");
    } else if (action === "delete-currency") {
      const dependents = state.holdings.filter((item) => item.currency === state.currencies.find((entry) => entry.id === id)?.currency);
      if (dependents.length) {
        showStatus("此幣別仍用於股票持倉，請先編輯或刪除相關持倉後再刪除匯率。", "error");
        return;
      }
      deleteEntry("currencies", id, "外幣資料");
    } else if (action === "edit-liability") {
      const item = state.liabilities.find((entry) => entry.id === id);
      if (!item) return;
      editingLiabilityId = id;
      showForm("liability-form", item, "liability-form-title", "編輯負債");
    } else if (action === "delete-liability") {
      deleteEntry("liabilities", id, "負債");
    }
  }

  function handleInstallmentSubmit(event) {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      const result = Finance.calculateInstallment(
        readNumber(form, "principal"),
        readNumber(form, "annualRate"),
        readNumber(form, "months")
      );
      setText("installment-monthly", formatInstallmentTwd(result.monthlyPayment));
      setText("installment-total", formatInstallmentTwd(result.totalPayment));
      setText("installment-interest", formatInstallmentTwd(result.totalInterest));
      setText("installment-summary", `${form.elements.months.value} 期等額本息；年利率 ${form.elements.annualRate.value}%。試算結果不會自動列入負債。`);
      document.getElementById("installment-empty").hidden = true;
      document.getElementById("installment-values").hidden = false;
      showStatus("分期試算完成。", "success");
    } catch (error) {
      showStatus(error.message, "error");
    }
  }

  function addAssetsView() {
    const view = document.getElementById("view-assets");
    view.innerHTML = `
      <div class="section-heading"><div><h2>現金與負債</h2><p>手動維護資產與負債餘額；收支記錄不會自動改動下列數值。</p></div></div>
      <div class="summary-grid compact-summary">
        <article class="summary-card"><div class="card-label">現金／存款</div><div class="summary-value" id="cash-summary">NT$0</div><div class="card-foot">新臺幣手動餘額</div></article>
        <article class="summary-card"><div class="card-label">總負債</div><div class="summary-value" id="liability-summary">NT$0</div><div class="card-foot">手動登錄餘額</div></article>
        <article class="summary-card"><div class="card-label">淨資產</div><div class="summary-value" id="net-summary">NT$0</div><div class="card-foot">總資產減總負債</div></article>
      </div>
      <article class="panel">
        <div class="panel-heading"><div><h2>現金／存款餘額</h2><p>以新臺幣記錄，不會與收支記錄自動連動。</p></div></div>
        <form id="cash-form" class="cash-form">
          <label for="cash-balance-input">目前餘額（TWD）</label>
          <div class="cash-input-row"><input id="cash-balance-input" type="number" min="0" step="0.01" required><button class="button button-primary" type="submit">更新餘額</button></div>
        </form>
      </article>
      <article class="panel">
        <div class="panel-heading"><div><h2>負債明細</h2><p>僅納入明確登錄的目前負債餘額。</p></div><button class="button button-primary" type="button" data-open-form="liability-form">＋ 新增負債</button></div>
        <form id="liability-form" class="editor-form nested-form" hidden>
          <div class="form-heading"><div><h3 id="liability-form-title">新增負債</h3><p>分期試算不會自動建立此筆資料</p></div><button class="icon-button" type="button" data-close-form="liability-form" aria-label="關閉表單">×</button></div>
          <input type="hidden" name="id">
          <div class="form-grid"><label>負債名稱<input name="name" type="text" maxlength="60" required placeholder="例如：信用貸款"></label><label>目前餘額（TWD）<input name="balanceTwd" type="number" min="0" step="0.01" required></label></div>
          <div class="form-actions"><button class="button button-secondary" type="button" data-close-form="liability-form">取消</button><button class="button button-primary" type="submit">儲存負債</button></div>
        </form>
        <div class="table-wrap"><table><thead><tr><th>項目</th><th class="amount-cell">目前餘額</th><th>更新日期</th><th class="action-cell">操作</th></tr></thead><tbody id="liabilities-table"></tbody></table></div>
      </article>`;
  }

  document.addEventListener("click", (event) => {
    const nav = event.target.closest("[data-view]");
    if (nav) {
      switchView(nav.dataset.view);
      return;
    }
    const opener = event.target.closest("[data-open-form]");
    if (opener) {
      const id = opener.dataset.openForm;
      const titleIds = { "transaction-form": "transaction-form-title", "holding-form": "holding-form-title", "currency-form": "currency-form-title", "liability-form": "liability-form-title" };
      const titlesByForm = { "transaction-form": "新增收支", "holding-form": "新增持倉", "currency-form": "新增外幣", "liability-form": "新增負債" };
      const viewsByForm = { "transaction-form": "transactions", "holding-form": "portfolio", "currency-form": "portfolio", "liability-form": "assets" };
      switchView(viewsByForm[id]);
      showForm(id, null, titleIds[id], titlesByForm[id]);
      return;
    }
    const closer = event.target.closest("[data-close-form]");
    if (closer) {
      closeForm(closer.dataset.closeForm);
      return;
    }
    const action = event.target.closest("[data-action]");
    if (action) {
      if (action.dataset.action === "google-sign-in") void beginGoogleSignIn();
      else if (action.dataset.action === "google-sign-out") void endGoogleSignIn();
      else if (action.dataset.action === "enter-local-mode") activateLocalMode();
      else if (action.dataset.action === "backup-local") downloadLocalBackup();
      else if (action.dataset.action === "import-local") void importLocalDataToCloud();
      else if (action.dataset.action === "retry-cloud-load" && currentUser) void handleAuthState(currentUser);
      else handleRowAction(action.dataset.action, action.dataset.id);
    }
  });

  document.getElementById("transaction-form").addEventListener("submit", handleTransactionSubmit);
  document.getElementById("holding-form").addEventListener("submit", handleHoldingSubmit);
  document.getElementById("currency-form").addEventListener("submit", handleCurrencySubmit);
  document.getElementById("installment-form").addEventListener("submit", handleInstallmentSubmit);
  document.getElementById("report-from").addEventListener("change", renderReport);
  document.getElementById("report-to").addEventListener("change", renderReport);
  ["transaction-type-filter", "transaction-from", "transaction-to"].forEach((id) =>
    document.getElementById(id).addEventListener("change", renderTransactions)
  );
  addAssetsView();
  document.getElementById("cash-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const amount = Number(document.getElementById("cash-balance-input").value);
    if (!Number.isFinite(amount) || amount < 0) {
      showStatus("現金／存款餘額必須為大於或等於零的有效數字。", "error");
      return;
    }
    const previousState = copyState(state);
    try {
      if (dataMode === "local") {
        state.cashBalanceTwd = amount;
        if (!saveLocalState()) {
          state = previousState;
          localState = copyState(previousState);
          render();
          return;
        }
        localState = copyState(state);
      } else if (dataMode === "cloud" && currentUid) {
        const uid = currentUid;
        await firebaseService.saveCashBalance(uid, amount, currentUser);
        if (uid !== currentUid || dataMode !== "cloud") return;
        state.cashBalanceTwd = amount;
      } else {
        throw new Error("目前資料尚未載入完成，請稍後再試。");
      }
      render();
      showStatus("現金／存款餘額已更新。", "success");
    } catch (error) {
      showStatus(`現金／存款餘額儲存失敗：${error.message}`, "error");
    }
  });
  document.getElementById("liability-form").addEventListener("submit", handleLiabilitySubmit);
  document.getElementById("today-label").textContent = new Intl.DateTimeFormat("zh-TW", { year: "numeric", month: "long", day: "numeric" }).format(today);
  document.getElementById("report-from").value = toDateString(new Date(today.getFullYear(), today.getMonth(), 1));
  document.getElementById("report-to").value = todayString;
  setAccountUi(dataMode);
  void initializeAuthentication();
})();
