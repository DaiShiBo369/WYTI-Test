// ============================================================================
//  WYTI 专业选择测试引擎  —  test.js
//  题目设计：MBTI式强迫选择法 + 大学生日常心理 + 轻松幽默风格
// ============================================================================

import { DIMENSION_LABELS, questions, departmentProfiles, departmentDescriptions, departmentMotto } from './catalog.mjs'
import { evaluate, version, newRound } from './engine.mjs'

(function() {
  "use strict";

  const badgeMap = {
    "能源与动力工程":     "images/badges/energy.png",
    "机械工程":           "images/badges/mechanical.png",
    "测控技术与仪器":     "images/badges/instrument.png",
    "工业工程":           "images/badges/industrial.png",
    "电气工程及其自动化": "images/badges/electrical.png",
    "微电子科学与工程":   "images/badges/microelectronics.png",
    "工程物理":           "images/badges/engineering-physics.png",
    "材料科学与工程":     "images/badges/materials.png",
    "软件工程":           "images/badges/software.png",
    "环境工程":           "images/badges/environment.png",
    "集成电路":           "images/badges/integrated-circuit.png"
  };

  const RADAR_MAX = 100;
  const RESULT_UPLOAD_CONFIG = {
    enabled: true,
    supabaseUrl: "https://ftvwvfbufgccufceewnz.supabase.co",
    supabaseAnonKey: "sb_publishable_8bT1wEYcrksiXmaK2gvO8A_11X8tyHn",
    provider: "supabase", // "supabase" | "custom"
    tableName: "wyti_results",
    // 推荐开启：通过 Supabase RPC 返回聚合计数，避免开放明细 select
    useCountRpc: true,
    countRpcName: "get_wyti_results_count",
    // 历史平均分（雷达图）建议走 RPC，失败时回退到前端聚合
    useAverageRpc: true,
    averageRpcName: "get_wyti_average_scores",
    // 生产建议：关闭前端回退聚合，避免实时计算开销与权限风险
    disableAverageFallback: true,
    averageFetchLimit: 500,
    customEndpoint: ""
  };
  const shareLandingUrl = "https://wyti.top";
  let currentQuestionIndex = 0;
  let userAnswers = new Array(questions.length).fill(null);
  let shuffledQuestions = [];
  let lastResultData = null;
  let changing = false;
  let transitionTimer;

  function getVisitorId() {
    const key = "wyti_visitor_id";
    try {
      let id = localStorage.getItem(key);
      if (!id) {
        id = "v_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 10);
        localStorage.setItem(key, id);
      }
      return id;
    } catch (_) {
      return "v_" + Date.now().toString(36);
    }
  }

  function buildResultPayload(result) {
    return {
      visitor_id: getVisitorId(),
      test_version: version,
      result_type: result.resultType,
      result_name: result.resultName,
      matched_departments: result.matchedDepts,
      quantitative_scores: result.scores,
      normalized_scores: result.scores,
      top_matches: result.topMatches,
      answers: userAnswers,
      question_order: shuffledQuestions.map(q => q.id),
      user_scores_raw: result.rawScores,
      page_url: window.location.origin + window.location.pathname,
      user_agent: navigator.userAgent,
      created_at_client: new Date().toISOString()
    };
  }

  async function uploadResultToSupabase(payload) {
    const base = (RESULT_UPLOAD_CONFIG.supabaseUrl || "").replace(/\/+$/, "");
    const key = RESULT_UPLOAD_CONFIG.supabaseAnonKey || "";
    const table = RESULT_UPLOAD_CONFIG.tableName || "wyti_results";
    if (!base || !key) throw new Error("Supabase 配置不完整");
    const res = await fetch(`${base}/rest/v1/${table}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "apikey": key,
        "Authorization": `Bearer ${key}`,
        "Prefer": "return=minimal"
      },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`Supabase 上传失败: ${res.status} ${text}`);
    }
  }

  async function uploadResultToCustomEndpoint(payload) {
    const endpoint = RESULT_UPLOAD_CONFIG.customEndpoint || "";
    if (!endpoint) throw new Error("customEndpoint 未配置");
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`自定义接口上传失败: ${res.status} ${text}`);
    }
  }

  async function saveResultToDatabase(result) {
    if (!RESULT_UPLOAD_CONFIG.enabled || !document.getElementById("allow-upload").checked) return;
    const payload = buildResultPayload(result);
    try {
      if (RESULT_UPLOAD_CONFIG.provider === "supabase") {
        await uploadResultToSupabase(payload);
      } else {
        await uploadResultToCustomEndpoint(payload);
      }
      refreshVisitorCounter();
      console.log("[WYTI DB] result saved");
    } catch (err) {
      console.error("[WYTI DB] save failed", err);
    }
  }

  function setVisitorCounterText(text) {
    const counterEl = document.getElementById("visitor-counter-text");
    if (counterEl) counterEl.textContent = text;
  }

  async function fetchUsageCountFromSupabase() {
    const base = (RESULT_UPLOAD_CONFIG.supabaseUrl || "").replace(/\/+$/, "");
    const key = RESULT_UPLOAD_CONFIG.supabaseAnonKey || "";
    const table = RESULT_UPLOAD_CONFIG.tableName || "wyti_results";
    if (!base || !key) return null;
    const tablePath = encodeURIComponent(table);
    const rpcName = RESULT_UPLOAD_CONFIG.countRpcName || "get_wyti_results_count";
    const useCountRpc = RESULT_UPLOAD_CONFIG.useCountRpc !== false;
    const url = useCountRpc
      ? `${base}/rest/v1/rpc/${encodeURIComponent(rpcName)}`
      : `${base}/rest/v1/${tablePath}?select=id&limit=1`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    let res;
    try {
      res = await fetch(url, {
        method: useCountRpc ? "POST" : "GET",
        headers: {
          "apikey": key,
          "Authorization": `Bearer ${key}`,
          "Prefer": "count=exact",
          "Content-Type": "application/json"
        },
        signal: controller.signal,
        body: useCountRpc ? "{}" : undefined
      });
    } finally {
      clearTimeout(timeoutId);
    }
    if (!res.ok) return null;

    // RPC 模式：期待返回 [{"count":123}] 或 {"count":123}
    if (useCountRpc) {
      const data = await res.json().catch(() => null);
      const row = Array.isArray(data) ? data[0] : data;
      const rawCount = row?.count ?? row;
      if (typeof rawCount !== "number" && !(typeof rawCount === "string" && /^\d+$/.test(rawCount))) return null;
      const total = Number(rawCount);
      return Number.isSafeInteger(total) && total >= 0 ? total : null;
    }

    // 旧模式：依赖 content-range 头
    const contentRange = res.headers.get("content-range") || "";
    const totalPart = contentRange.split("/")[1];
    const total = Number(totalPart);
    if (!Number.isFinite(total)) return null;
    return total;
  }

  function extractAverageScoresFromPayload(payload) {
    const row = Array.isArray(payload) ? payload[0] : payload;
    if (!row || typeof row !== "object") return null;
    const candidates = [
      row,
      row.avg_scores,
      row.average_scores,
      row.quantitative_scores,
      row.normalized_scores
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (!candidate || typeof candidate !== "object") continue;
      const M = Number(candidate.M ?? candidate.m ?? candidate.avg_m ?? candidate.m_avg);
      const D = Number(candidate.D ?? candidate.d ?? candidate.avg_d ?? candidate.d_avg);
      const P = Number(candidate.P ?? candidate.p ?? candidate.avg_p ?? candidate.p_avg);
      const S = Number(candidate.S ?? candidate.s ?? candidate.avg_s ?? candidate.s_avg);
      const V = Number(candidate.V ?? candidate.v ?? candidate.avg_v ?? candidate.v_avg);
      if ([M, D, P, S, V].every(v => Number.isFinite(v) && v >= 0) && M+D+P+S+V > 0) return { M, D, P, S, V };
    }
    return null;
  }

  async function fetchAverageScoresFromSupabase() {
    const base = (RESULT_UPLOAD_CONFIG.supabaseUrl || "").replace(/\/+$/, "");
    const key = RESULT_UPLOAD_CONFIG.supabaseAnonKey || "";
    const table = RESULT_UPLOAD_CONFIG.tableName || "wyti_results";
    if (!RESULT_UPLOAD_CONFIG.enabled || !base || !key || RESULT_UPLOAD_CONFIG.provider !== "supabase") return null;

    const headers = {
      "apikey": key,
      "Authorization": `Bearer ${key}`,
      "Content-Type": "application/json"
    };

    // 1) 优先 RPC 取聚合
    const useAverageRpc = RESULT_UPLOAD_CONFIG.useAverageRpc !== false;
    if (useAverageRpc) {
      const rpcName = RESULT_UPLOAD_CONFIG.averageRpcName || "get_wyti_average_scores";
      const rpcUrl = `${base}/rest/v1/rpc/${encodeURIComponent(rpcName)}`;
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 6000);
      try {
        const res = await fetch(rpcUrl, {
          method: "POST",
          headers,
          body: "{}",
          signal: controller.signal
        });
        if (res.ok) {
          const data = await res.json().catch(() => null);
          const avgFromRpc = extractAverageScoresFromPayload(data);
          if (avgFromRpc) return avgFromRpc;
        }
      } catch (_) {
        // ignore and fallback
      } finally {
        clearTimeout(timeoutId);
      }
    }

    if (RESULT_UPLOAD_CONFIG.disableAverageFallback) {
      return null;
    }

    // 2) 回退：拉取最近记录在前端做平均
    const limit = Math.max(50, Number(RESULT_UPLOAD_CONFIG.averageFetchLimit) || 500);
    const tablePath = encodeURIComponent(table);
    const fallbackUrl = `${base}/rest/v1/${tablePath}?select=normalized_scores,quantitative_scores&order=created_at_client.desc&limit=${limit}`;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 7000);
    try {
      const res = await fetch(fallbackUrl, {
        method: "GET",
        headers,
        signal: controller.signal
      });
      if (!res.ok) return null;
      const rows = await res.json().catch(() => []);
      if (!Array.isArray(rows) || rows.length === 0) return null;
      let sumM = 0, sumD = 0, sumP = 0, sumS = 0, sumV = 0, count = 0;
      rows.forEach(row => {
        const scoreObj = row?.normalized_scores || row?.quantitative_scores;
        if (!scoreObj || typeof scoreObj !== "object") return;
        const M = Number(scoreObj.M);
        const D = Number(scoreObj.D);
        const P = Number(scoreObj.P);
        const S = Number(scoreObj.S);
        const V = Number(scoreObj.V);
        if (![M, D, P, S, V].every(Number.isFinite)) return;
        sumM += M; sumD += D; sumP += P; sumS += S; sumV += V; count += 1;
      });
      if (!count) return null;
      return {
        M: sumM / count,
        D: sumD / count,
        P: sumP / count,
        S: sumS / count,
        V: sumV / count
      };
    } catch (_) {
      return null;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  function normalizeScoresForRadar(input) {
    const dims = ["M", "D", "P", "S", "V"];
    const safe = {};
    let total = 0;
    dims.forEach(dim => {
      const v = Number(input?.[dim]);
      const safeVal = Number.isFinite(v) && v > 0 ? v : 0;
      safe[dim] = safeVal;
      total += safeVal;
    });
    if (total <= 0) {
      return { M: 0, D: 0, P: 0, S: 0, V: 0 };
    }
    const normalized = {};
    dims.forEach(dim => {
      normalized[dim] = (safe[dim] / total) * 100;
    });
    return normalized;
  }

  function scaleScoresToRelativePercent(baseScores, dimOrder, labelResolver, scaleMax) {
    const maxVal = Number.isFinite(Number(scaleMax)) && Number(scaleMax) > 0
      ? Number(scaleMax)
      : Math.max(...dimOrder.map(dim => Number(baseScores?.[dim]) || 0), 1);
    return dimOrder.map(dim => {
      const raw = Number(baseScores?.[dim]) || 0;
      const pct = Math.round((raw / maxVal) * 100);
      return {
        key: dim,
        name: labelResolver(dim),
        value: Math.max(0, Math.min(100, pct))
      };
    });
  }

  async function refreshVisitorCounter() {
    setVisitorCounterText("您是正在探索此测试的未小羊");
    if (!RESULT_UPLOAD_CONFIG.enabled || RESULT_UPLOAD_CONFIG.provider !== "supabase") {
      return;
    }
    try {
      const usageCount = await fetchUsageCountFromSupabase();
      if (usageCount === null) {
        setVisitorCounterText("您是正在探索此测试的未小羊");
        return;
      }
      setVisitorCounterText(`已收录 ${usageCount} 份答卷`);
    } catch (_) {
      setVisitorCounterText("您是正在探索此测试的未小羊");
    }
  }

  function switchPage(fromId, toId) {
    document.getElementById(fromId).classList.remove("active");
    document.getElementById(toId).classList.add("active");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function renderQuestion(index) {
    currentQuestionIndex = index;
    const q = shuffledQuestions[index];
    document.getElementById("current-question").textContent = index + 1;
    document.getElementById("total-questions").textContent = questions.length;
    const progress = Math.round(((index + 1) / questions.length) * 100);
    document.getElementById("progress-bar").style.width = progress + "%";
    document.getElementById("question-category").textContent = "请选择最符合你的一项";
    document.getElementById("question-text").textContent = q.text;
    const imgWrapper = document.getElementById("question-image-wrapper");
    const imgEl = document.getElementById("question-image");
    if (imgWrapper && imgEl && q.img) {
      imgEl.src = q.img; imgEl.alt = "问题" + q.id + "配图";
      imgWrapper.classList.remove("hidden");
    } else if (imgWrapper) { imgWrapper.classList.add("hidden"); }

    const container = document.getElementById("options-container");
    container.innerHTML = "";
    q.options.forEach((opt, i) => {
      const card = document.createElement("button");
      card.className = "w-full text-left option-card glass rounded-xl p-4 cursor-pointer pop-in";
      card.dataset.index = i;
      card.style.animationDelay = `${i * 40}ms`;
      card.innerHTML = `
        <div class="flex items-start">
            <div class="w-8 h-8 rounded-full bg-gradient-to-r from-sky-500 to-sky-400 text-white flex items-center justify-center font-semibold mr-4 flex-shrink-0 text-sm">
            ${String.fromCharCode(65 + i)}
          </div>
          <p class="text-gray-700 font-medium leading-relaxed">${opt.text}</p>
        </div>`;
      card.addEventListener("click", () => { if (!changing && currentQuestionIndex === index) selectOption(i, opt.id); });
      container.appendChild(card);
    });
    if (userAnswers[index] !== null) {
      const cards = container.querySelectorAll(".option-card");
      const selected = q.options.findIndex(option => option.id === userAnswers[index]);
      cards[selected]?.classList.add("selected");
    }
    document.getElementById("prev-button").disabled = (index === 0);
    const nextBtn = document.getElementById("next-button");
    nextBtn.innerHTML = index === questions.length - 1
      ? "查看结果 <i class=\"fas fa-check ml-2\"></i>"
      : "下一题 <i class=\"fas fa-arrow-right ml-2\"></i>";
  }

  window.showQuestion = function(index) {
    const stage = document.getElementById("question-content");
    if (!stage) {
      renderQuestion(index);
      return;
    }
    if (changing) return;
    changing = true;
    if (!stage.classList.contains("entered")) {
      stage.classList.add("entered");
    }
    stage.classList.remove("entered", "entering");
    stage.classList.add("leaving");
    transitionTimer = setTimeout(() => {
      renderQuestion(index);
      changing = false;
      stage.classList.remove("leaving");
      stage.classList.add("entering");
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          stage.classList.remove("entering");
          stage.classList.add("entered");
        });
      });
    }, 170);
  };

  function selectOption(optionIndex, originalId) {
    const container = document.getElementById("options-container");
    const cards = container.querySelectorAll(".option-card");
    cards.forEach(c => c.classList.remove("selected"));
    cards[optionIndex].classList.add("selected");
    cards[optionIndex].classList.remove("option-clicked");
    cards[optionIndex].offsetWidth;
    cards[optionIndex].classList.add("option-clicked");
    try {
      if (navigator.vibrate) navigator.vibrate(15);
    } catch (_) {}
    userAnswers[currentQuestionIndex] = originalId;
  }

  window.showPreviousQuestion = function() {
    if (!changing && currentQuestionIndex > 0) window.showQuestion(currentQuestionIndex - 1);
  };

  window.showNextQuestion = function() {
    if (changing || lastResultData || userAnswers[currentQuestionIndex] === null) return false;
    if (currentQuestionIndex === questions.length - 1) return !userAnswers.includes(null);
    window.showQuestion(currentQuestionIndex + 1);
    return false;
  };

  window.resetTest = function() {
    currentQuestionIndex = 0;
    userAnswers = new Array(questions.length).fill(null);
    clearTimeout(transitionTimer);
    changing = false;
    lastResultData = null;
    shuffledQuestions = newRound();
    document.getElementById("allow-upload").checked = false;
    document.getElementById("welcome-count").textContent = questions.length;
    if (window.radarChartInstance) { window.radarChartInstance.destroy(); window.radarChartInstance = null; }
  };

  function renderStoryEnding(result) {
    const storyTitleEl = document.getElementById("story-title");
    const storyDescEl = document.getElementById("story-description");
    const storyTimelineEl = document.getElementById("story-timeline");
    if (!storyTitleEl || !storyDescEl || !storyTimelineEl) return;

    const dimOrder = ["M", "D", "P", "S", "V"];
    const sortedDims = dimOrder
      .map(key => ({ key, value: result.scores[key] || 0 }))
      .sort((a, b) => b.value - a.value);
    const lead = sortedDims[0];
    const support = sortedDims[1];
    const leadName = DIMENSION_LABELS[lead.key].name;
    const supportName = DIMENSION_LABELS[support.key].name;
    const _maxVal = Math.max(...dimOrder.map(dim => result.scores[dim]), 1);
    const leadPct = Math.round((lead.value / _maxVal) * 100);
    const supportPct = Math.round((support.value / _maxVal) * 100);
    const stageTitle = result.resultType === "cross"
      ? `🎬 双线剧情已解锁：${result.resultName}`
      : `🎬 主线剧情已解锁：${result.resultName}`;
    const roleMap = {
      M: "动手开荒型选手",
      D: "逻辑分析型选手",
      P: "原理洞察型选手",
      S: "全局调度型选手",
      V: "价值驱动型选手"
    };

    const timeline = [
      `【序章】你以 ${leadName}（${leadPct}%）开局，自带 ${roleMap[lead.key]} 气质。`,
      `【转折】${supportName}（${supportPct}%）成为你的副技能，让你在复杂任务里更稳。`,
      `【终章】你最终点亮「${result.resultName}」方向，下一步建议是：${result.resultGrowth}`
    ];

    storyTitleEl.textContent = stageTitle;
    storyDescEl.textContent = `这不是唯一答案，但它很像你当前版本的“成长主线”。`;
    storyTimelineEl.innerHTML = timeline
      .map(item => `<div class="story-line-item">${item}</div>`)
      .join("");
  }

  // ==================== showResult() — 含院徽+院训+定量分数 ====================
  window.showResult = function() {
    if (changing || lastResultData || userAnswers.includes(null)) return;
    const result = evaluate(shuffledQuestions.map(q => q.id), userAnswers);
    lastResultData = result;
    saveResultToDatabase(result);

    const badgeEl = document.getElementById("result-badge");
    const crossDeptsEl = document.getElementById("result-cross-depts");
    const titleEl = document.getElementById("result-title");
    const descEl = document.getElementById("result-description");

    if (result.resultType === "cross") {
      badgeEl.innerHTML = "<span class=\"cross-tag\">🔄 交叉工程方向</span>";
      titleEl.textContent = result.resultName;
      crossDeptsEl.innerHTML = result.matchedDepts.map(d => `<span class="cross-tag">${d}</span>`).join("");
      crossDeptsEl.classList.remove("hidden");
    } else {
      badgeEl.innerHTML = "<span class=\"cross-tag\">🎯 推荐专业</span>";
      titleEl.textContent = result.resultName;
      crossDeptsEl.classList.add("hidden");
    }
    descEl.textContent = result.resultDesc;

    // 院徽展示（正方形 + 根据照片大小自动匹配）
    const badgeImgWrapper = document.getElementById("result-badge-img-wrapper");
    if (result.resultType === "cross") {
      const paths = result.matchedDepts.map(name => badgeMap[name]);
      if (paths && paths.length >= 2) {
        badgeImgWrapper.innerHTML = `
          <img src="${paths[0]}" class="badge-img-cross-left"
               onerror="this.style.display='none';this.parentElement.querySelector('.fb-cross').style.display='flex'">
          <img src="${paths[1]}" class="badge-img-cross-right"
               onerror="this.style.display='none'">
          <div class="fb-cross" style="display:none">
            <div class="badge-fallback square"><span>${result.matchedDepts[0].charAt(0)}</span></div>
            <div class="badge-fallback square"><span>${result.matchedDepts[1].charAt(0)}</span></div>
          </div>`;
      }
    } else {
      const path = badgeMap[result.resultName];
      if (path) {
        badgeImgWrapper.innerHTML = `
          <img src="${path}" class="badge-img-single"
               onerror="this.style.display='none';this.parentElement.querySelector('.fb-single').style.display='flex'">
          <div class="fb-single" style="display:none">
            <div class="badge-fallback square large"><span>${result.resultName.charAt(0)}</span></div>
          </div>`;
      }
    }

    // 院训展示
    const mottoEl = document.getElementById("result-motto");
    const mottoForDisplay = result.resultType === "cross"
      ? (departmentMotto[result.matchedDepts[0]] || "自强不息，厚德载物")
      : (departmentMotto[result.resultName] || "自强不息，厚德载物");
    mottoEl.querySelector(".motto-text").textContent = mottoForDisplay;
    mottoEl.style.display = "block";

        // ==================== 五维相对强度条形图（相对最强维度 = 100%）====================
    const dimContainer = document.getElementById("dimensions-container");
    dimContainer.innerHTML = "";
    const dimOrder = ["M", "D", "P", "S", "V"];
    const maxScore = Math.max(...dimOrder.map(dim => result.scores[dim]), 1);
    dimOrder.forEach(dim => {
      const val = result.scores[dim]; // 原始定量分
      const relativePct = Math.round((val / maxScore) * 100);
      const isStrongest = (val === maxScore);
      const info = DIMENSION_LABELS[dim];
      const row = document.createElement("div");
      row.innerHTML = `
        <div class="flex items-center mb-1">
          <span class="text-lg mr-2">${info.icon}</span>
          <span class="font-medium text-gray-700 w-24">${info.name}</span>
          <span class="font-bold text-primary-600 ml-auto">${isStrongest ? '🏆最强 ' : ''}${relativePct}%</span>
        </div>
        <div class="match-bar-bg">
          <div class="match-bar-fill dimension-bar" style="width: 0%" data-width="${relativePct}%"></div>
        </div>`;
      dimContainer.appendChild(row);
    });
    setTimeout(() => {
      dimContainer.querySelectorAll(".dimension-bar").forEach(bar => {
        bar.style.width = bar.dataset.width;
      });
    }, 100);

    // 五维雷达图（支持叠加历史回答均值）
    const currentRadarBase = normalizeScoresForRadar(result.scores || {});
    const currentRadarDims = scaleScoresToRelativePercent(
      currentRadarBase,
      dimOrder,
      dim => DIMENSION_LABELS[dim].name
    );
    createRadarChart(currentRadarDims);
    result.average = fetchAverageScoresFromSupabase().catch(() => null);
    result.average.then(average => {
      if (!average || lastResultData !== result) return;
      const historical = normalizeScoresForRadar(average);
      const max = Math.max(...Object.values(currentRadarBase), ...Object.values(historical));
      const scale = base => scaleScoresToRelativePercent(base, dimOrder, d => DIMENSION_LABELS[d].name, max);
      createRadarChart(scale(currentRadarBase), scale(historical));
    });

    const topContainer = document.getElementById("top-matches-container");
    topContainer.replaceChildren();
    const topMatchesList = result.topMatches;
    topMatchesList.forEach((m) => {
      const originalPct = Math.round(m.score * 1000) / 10;
      const safeDisplayPct = Math.max(0, Math.min(100, originalPct));
      const barWidthPct = safeDisplayPct;
      const isPrimary = result.matchedDepts.includes(m.name);
      const row = document.createElement("div");
      row.className = "flex items-center";
      row.innerHTML = `
        <span class="w-32 md:w-40 text-sm font-medium text-gray-700 truncate">${m.name}</span>
        <div class="flex-1 match-bar-bg mx-3">
          <div class="match-bar-fill" style="width: 0%; opacity: ${isPrimary ? 1 : 0.6}" data-width="${barWidthPct}%"></div>
        </div>
        <span class="w-12 text-sm font-bold text-primary-600 text-right">${safeDisplayPct}%</span>`;
      topContainer.appendChild(row);
    });
    setTimeout(() => {
      topContainer.querySelectorAll(".match-bar-fill").forEach(bar => {
        bar.style.width = bar.dataset.width;
      });
    }, 200);

    // 优势维度 Top 3
    const strengthsList = document.getElementById("strengths-list");
    strengthsList.innerHTML = "";
    const sortedDims = dimOrder.map(d => ({ key: d, val: result.scores[d] }))
      .sort((a, b) => b.val - a.val).slice(0, 3);
    const _maxForStrengths = Math.max(...sortedDims.map(d => d.val), 1);
    sortedDims.forEach(d => {
      const relativePct = Math.round((d.val / _maxForStrengths) * 100);
      const li = document.createElement("li");
      li.className = "flex items-center";
      li.innerHTML = `<span class="text-green-500 mr-2"><i class="fas fa-check-circle"></i></span>
        <span>${DIMENSION_LABELS[d.key].name} — ${relativePct}%</span>`;
      strengthsList.appendChild(li);
    });

    // 发展建议
    const suggestionsList = document.getElementById("suggestions-list");
    suggestionsList.innerHTML = "";
    [result.resultGrowth, result.supplementaryAdvice].forEach(text => {
      const li = document.createElement("li");
      li.className = "flex items-start";
      li.innerHTML = `<span class="text-primary-500 mr-2 mt-1"><i class="fas fa-lightbulb"></i></span> <span>${text}</span>`;
      suggestionsList.appendChild(li);
    });

    // 补充建议
    const supBox = document.getElementById("supplementary-box");
    document.getElementById("supplementary-text").textContent =
      `维度【${DIMENSION_LABELS[result.minDim].name}】稍低于其他维度。${result.supplementaryAdvice}`;
    supBox.classList.remove("hidden");

    renderStoryEnding(result);

    // 推荐专业卡片 Top 3
    const recContainer = document.getElementById("recommended-majors");
    recContainer.innerHTML = "";
    result.topMatches.slice(0, 3).forEach(m => {
      const prof = departmentProfiles[m.name];
      const topDim = Object.keys(prof).reduce((a, b) => prof[a] > prof[b] ? a : b);
      const card = document.createElement("div");
      card.className = "glass rounded-xl p-5 text-center hover:shadow-lg transition";
      card.innerHTML = `
        <div class="text-3xl mb-3">${DIMENSION_LABELS[topDim].icon}</div>
        <h4 class="font-bold text-primary-700 mb-2">${m.name}</h4>
        <p class="text-xs text-gray-500">${departmentDescriptions[m.name].substring(0, 50)}...</p>`;
      recContainer.appendChild(card);
    });
  };

  function createRadarChart(dimensions, historicalDimensions) {
    if (typeof window.Chart !== "function") {
      document.getElementById("radarChart")?.parentElement.replaceChildren("雷达图暂不可用，请参考上方五维条形图。");
      return;
    }
    const ctx = document.getElementById("radarChart").getContext("2d");
    if (window.radarChartInstance) { window.radarChartInstance.destroy(); }
    const datasets = [{
      label: "你的能力分布",
      data: dimensions.map(d => d.value),
      backgroundColor: "rgba(56, 189, 248, 0.2)",
      borderColor: "rgba(56, 189, 248, 1)",
      borderWidth: 2,
      pointBackgroundColor: "rgba(56, 189, 248, 1)",
      pointBorderColor: "#fff",
      pointHoverBackgroundColor: "#fff",
      pointHoverBorderColor: "rgba(56, 189, 248, 1)"
    }];
    if (Array.isArray(historicalDimensions) && historicalDimensions.length === dimensions.length) {
      datasets.push({
        label: "历史回答均值",
        data: historicalDimensions.map(d => d.value),
        backgroundColor: "rgba(249, 115, 22, 0.08)",
        borderColor: "#f97316",
        borderWidth: 2,
        borderDash: [8, 6],
        pointBackgroundColor: "#f97316",
        pointBorderColor: "#fff",
        pointHoverBackgroundColor: "#fff",
        pointHoverBorderColor: "#f97316"
      });
    }
    window.radarChartInstance = new Chart(ctx, {
      type: "radar",
      data: {
        labels: dimensions.map(d => d.name),
        datasets
      },
      options: {
        responsive: true, maintainAspectRatio: true,
        scales: {
          r: {
            beginAtZero: true, max: RADAR_MAX,
            ticks: { stepSize: Math.round(RADAR_MAX / 4), font: { size: 11 } },
            pointLabels: { font: { size: 13, weight: "600" }, color: "#374151" }
          }
        },
        plugins: { legend: { position: "bottom", labels: { font: { size: 13 } } } }
      }
    });
  }

  function getShareCardSubtitle(result, topDims) {
    if (result.resultType === "cross") {
      return `双向适配：${result.matchedDepts.join(" × ")}`;
    }
    return `高能标签：${topDims.map(dim => DIMENSION_LABELS[dim.key].name).join(" + ")}`;
  }

  function drawMultilineText(ctx, text, x, y, maxWidth, lineHeight, maxLines) {
    let line = "";
    const lines = [];
    for (const char of text) {
      const test = line + char;
      if (ctx.measureText(test).width > maxWidth && line !== "") {
        lines.push(line);
        line = char;
      } else {
        line = test;
      }
      if (lines.length >= maxLines) break;
    }
    if (lines.length < maxLines && line) lines.push(line);
    const rendered = lines.slice(0, maxLines);
    rendered.forEach((item, idx) => {
      ctx.fillText(item, x, y + idx * lineHeight);
    });
  }

  function loadImageSafe(src) {
    return new Promise(resolve => {
      if (!src) {
        resolve(null);
        return;
      }
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = src;
    });
  }

  function isWeChatBrowser() {
    return /micromessenger/i.test(navigator.userAgent || "");
  }

  function promptOpenWeChatFloatWindowPage() {
    if (!isWeChatBrowser()) return;
    const targetUrl = shareLandingUrl;
    const shouldOpen = window.confirm("分享图已生成。是否现在打开测试主页以添加微信浮窗？");
    if (!shouldOpen) return;
    alert("打开页面后，点击微信右上角“···”，选择“浮窗”即可。");
    window.location.href = targetUrl;
  }

  function drawRoundedImage(ctx, img, x, y, size, radius) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + size - radius, y);
    ctx.quadraticCurveTo(x + size, y, x + size, y + radius);
    ctx.lineTo(x + size, y + size - radius);
    ctx.quadraticCurveTo(x + size, y + size, x + size - radius, y + size);
    ctx.lineTo(x + radius, y + size);
    ctx.quadraticCurveTo(x, y + size, x, y + size - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
    ctx.clip();

    // 背景底色，避免 contain 留白区域透明时观感突兀
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(x, y, size, size);

    // 等比完整显示（contain）避免图片被截掉
    const imgW = img.naturalWidth || img.width || size;
    const imgH = img.naturalHeight || img.height || size;
    const scale = Math.min(size / imgW, size / imgH);
    const drawW = imgW * scale;
    const drawH = imgH * scale;
    const drawX = x + (size - drawW) / 2;
    const drawY = y + (size - drawH) / 2;
    ctx.drawImage(img, drawX, drawY, drawW, drawH);
    ctx.restore();
  }

  function drawBadgeFallback(ctx, label, x, y, size) {
    const grad = ctx.createLinearGradient(x, y, x + size, y + size);
    grad.addColorStop(0, "#0ea5e9");
    grad.addColorStop(1, "#38bdf8");
    ctx.fillStyle = grad;
    ctx.fillRect(x, y, size, size);
    ctx.fillStyle = "#ffffff";
    ctx.font = "bold 58px Inter, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText((label || "W").charAt(0), x + size / 2, y + size / 2);
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
  }

  function drawShareRadarChart(ctx, dimensions, centerX, centerY, radius, historicalDimensions) {
    if (!Array.isArray(dimensions) || dimensions.length === 0) return;
    const total = dimensions.length;
    const levels = 4;
    const angleOffset = -Math.PI / 2;

    const getPoint = (index, ratio) => {
      const angle = angleOffset + (Math.PI * 2 * index) / total;
      const r = radius * ratio;
      return { x: centerX + Math.cos(angle) * r, y: centerY + Math.sin(angle) * r };
    };

    ctx.save();

    // Grid rings
    ctx.strokeStyle = "rgba(100,116,139,0.24)";
    ctx.lineWidth = 1;
    for (let level = 1; level <= levels; level++) {
      const ratio = level / levels;
      ctx.beginPath();
      for (let i = 0; i < total; i++) {
        const p = getPoint(i, ratio);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.closePath();
      ctx.stroke();
    }

    // Axis lines
    for (let i = 0; i < total; i++) {
      const p = getPoint(i, 1);
      ctx.beginPath();
      ctx.moveTo(centerX, centerY);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
    }

    // Data polygon
    ctx.beginPath();
    for (let i = 0; i < total; i++) {
      const value = Number.isFinite(Number(dimensions[i].value)) ? Number(dimensions[i].value) : 0;
      const ratio = Math.max(0, Math.min(1, value / 100));
      const p = getPoint(i, ratio);
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    }
    ctx.closePath();
    ctx.fillStyle = "rgba(102, 204, 255, 0.24)";
    ctx.strokeStyle = "#38bdf8";
    ctx.lineWidth = 2;
    ctx.fill();
    ctx.stroke();

    // Historical average polygon overlay
    if (Array.isArray(historicalDimensions) && historicalDimensions.length === total) {
      ctx.beginPath();
      for (let i = 0; i < total; i++) {
        const value = Number.isFinite(Number(historicalDimensions[i].value)) ? Number(historicalDimensions[i].value) : 0;
        const ratio = Math.max(0, Math.min(1, value / 100));
        const p = getPoint(i, ratio);
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      }
      ctx.closePath();
      ctx.strokeStyle = "#f97316";
      ctx.lineWidth = 3;
      ctx.setLineDash([10, 6]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Vertex dots
    for (let i = 0; i < total; i++) {
      const value = Number.isFinite(Number(dimensions[i].value)) ? Number(dimensions[i].value) : 0;
      const ratio = Math.max(0, Math.min(1, value / 100));
      const p = getPoint(i, ratio);
      ctx.beginPath();
      ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = "#0ea5e9";
      ctx.fill();
    }

    // Labels
    ctx.fillStyle = "#334155";
    ctx.font = "600 20px Inter, 'Microsoft YaHei', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let i = 0; i < total; i++) {
      const p = getPoint(i, 1.18);
      const label = dimensions[i].label || dimensions[i].key || "";
      ctx.fillText(label, p.x, p.y);
    }

    // Legend
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#0ea5e9";
    ctx.fillRect(centerX - radius, centerY + radius + 28, 16, 4);
    ctx.fillStyle = "#475569";
    ctx.font = "500 16px Inter, 'Microsoft YaHei', sans-serif";
    ctx.fillText("当前结果", centerX - radius + 24, centerY + radius + 30);
    if (Array.isArray(historicalDimensions) && historicalDimensions.length === total) {
      ctx.strokeStyle = "#f97316";
      ctx.lineWidth = 3;
      ctx.setLineDash([10, 6]);
      ctx.beginPath();
      ctx.moveTo(centerX - radius + 130, centerY + radius + 30);
      ctx.lineTo(centerX - radius + 152, centerY + radius + 30);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#475569";
      ctx.fillText("历史回答均值", centerX - radius + 160, centerY + radius + 30);
    } else {
      ctx.fillStyle = "#94a3b8";
      ctx.fillText("历史回答均值未就绪", centerX - radius + 130, centerY + radius + 30);
    }

    ctx.restore();
  }

  const SHARE_RADAR_SHORT_LABELS = {
    M: "M 实践",
    D: "D 编程",
    P: "P 理论",
    S: "S 系统",
    V: "V 价值"
  };

  async function buildShareImageBlob(result) {
    const mascotImage = await loadImageSafe("images/mascot.png") || await loadImageSafe("images/mascot.svg");
    const [primaryBadgeImage, secondaryBadgeImage, qrImage, historicalAverageScores] = await Promise.all([
      loadImageSafe(badgeMap[result.matchedDepts[0]]),
      loadImageSafe(badgeMap[result.matchedDepts[1]]),
      loadImageSafe("images/wyti-qr.png"),
      result.average
    ]);

    return new Promise((resolve, reject) => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 1080;
        canvas.height = 1350;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("无法创建画布上下文");

        const grad = ctx.createLinearGradient(0, 0, canvas.width, canvas.height);
        grad.addColorStop(0, "#e0f2fe");
        grad.addColorStop(0.55, "#f3e8ff");
        grad.addColorStop(1, "#fdf4ff");
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        ctx.fillStyle = "rgba(255,255,255,0.88)";
        ctx.fillRect(80, 90, canvas.width - 160, canvas.height - 180);

        const dimOrder = ["M", "D", "P", "S", "V"];
        const currentRadarBase = normalizeScoresForRadar(result.scores || {});
        const historicalRadarBase = historicalAverageScores
          ? normalizeScoresForRadar(historicalAverageScores)
          : null;
        const maxScore = Math.max(...dimOrder.map(key => Number(currentRadarBase[key]) || 0), 1);
        const topDims = dimOrder
          .map(key => {
            const rawValue = Number(currentRadarBase[key]);
            const safeRaw = Number.isFinite(rawValue) ? Math.max(0, rawValue) : 0;
            // 与结果页口径一致：相对最强维度 = 100%
            const relativeValue = Math.round((safeRaw / maxScore) * 100);
            return { key, value: Math.max(0, Math.min(100, relativeValue)) };
          })
          .sort((a, b) => b.value - a.value)
          .slice(0, 2);
        const historicalMax = historicalRadarBase
          ? Math.max(...dimOrder.map(key => Number(historicalRadarBase[key]) || 0), 0)
          : 0;
        const radarScaleMax = Math.max(maxScore, historicalMax, 1);
        const radarDims = dimOrder.map(key => ({
          key,
          label: SHARE_RADAR_SHORT_LABELS[key] || key,
          value: Math.max(0, Math.min(100, Math.round(((Number(currentRadarBase[key]) || 0) / radarScaleMax) * 100)))
        }));
        const historicalRadarDims = historicalRadarBase
          ? dimOrder.map(key => ({
            key,
            label: SHARE_RADAR_SHORT_LABELS[key] || key,
            value: Math.max(0, Math.min(100, Math.round(((Number(historicalRadarBase[key]) || 0) / radarScaleMax) * 100)))
          }))
          : null;

        ctx.fillStyle = "#0f172a";
        ctx.font = "bold 54px Inter, sans-serif";
        ctx.fillText("WYTI 未央专业选择测试", 140, 220);
        ctx.fillStyle = "#475569";
        ctx.font = "32px Inter, sans-serif";
        ctx.fillText("你的支线剧情卡已生成", 140, 278);

        ctx.fillStyle = "#7dd3fc";
        ctx.font = "bold 64px Inter, sans-serif";
        drawMultilineText(ctx, result.resultName, 140, 370, 595, 73, 2);

        const badgeSize = 200;
        const badgeX =750
        const badgeY = 240;
        if (result.resultType === "cross") {
          const crossBadgeSize = 124;
          const leftX = badgeX + 26;
          const leftY = badgeY + 24;
          const rightX = badgeX + 86;
          const rightY = badgeY + 58;

          ctx.save();
          ctx.translate(leftX + crossBadgeSize / 2, leftY + crossBadgeSize / 2);
          ctx.rotate(-0.1);
          if (primaryBadgeImage) {
            drawRoundedImage(ctx, primaryBadgeImage, -crossBadgeSize / 2, -crossBadgeSize / 2, crossBadgeSize, 18);
          } else {
            drawBadgeFallback(ctx, result.matchedDepts[0] || "交", -crossBadgeSize / 2, -crossBadgeSize / 2, crossBadgeSize);
          }
          ctx.restore();

          ctx.save();
          ctx.translate(rightX + crossBadgeSize / 2, rightY + crossBadgeSize / 2);
          ctx.rotate(0.1);
          if (secondaryBadgeImage) {
            drawRoundedImage(ctx, secondaryBadgeImage, -crossBadgeSize / 2, -crossBadgeSize / 2, crossBadgeSize, 18);
          } else {
            drawBadgeFallback(ctx, result.matchedDepts[1] || "叉", -crossBadgeSize / 2, -crossBadgeSize / 2, crossBadgeSize);
          }
          ctx.restore();
        } else if (primaryBadgeImage) {
          drawRoundedImage(ctx, primaryBadgeImage, badgeX, badgeY, badgeSize, 20);
        } else {
          drawBadgeFallback(ctx, result.resultName || "W", badgeX, badgeY, badgeSize);
        }

        ctx.fillStyle = "#334155";
        ctx.font = "30px Inter, sans-serif";
        drawMultilineText(ctx, getShareCardSubtitle(result, topDims), 140, 494, 790, 40, 2);

        ctx.fillStyle = "#0ea5e9";
        ctx.font = "bold 34px Inter, sans-serif";
        ctx.fillText("Top 能力标签", 140, 650);
        drawShareRadarChart(ctx, radarDims, 740, 750, 150, historicalRadarDims);

        topDims.forEach((dim, idx) => {
          const y = 730 + idx * 100;
          const info = DIMENSION_LABELS[dim.key];
          ctx.fillStyle = "#1e293b";
          ctx.font = "600 32px Inter, sans-serif";
          ctx.fillText(`${info.icon} ${info.name}`, 140, y);
          ctx.fillStyle = "#6366f1";
          // 数值统一使用系统字体回退，降低 Canvas 文本渲染异常概率
          ctx.font = "bold 30px Arial, 'Microsoft YaHei', sans-serif";
          ctx.fillText(`${dim.value}/100`, 400, y);
        });

        ctx.fillStyle = "#334155";
        ctx.font = "28px Inter, sans-serif";
        drawMultilineText(ctx, `剧情一句话：${result.resultDesc}`, 140, 974, 800, 34, 4);

        if (mascotImage) {
          drawRoundedImage(ctx, mascotImage, 620, 1100, 150, 24);
        } else {
          const mx = 560;
          const my = 1100;
          const size = 160;
          const mGrad = ctx.createLinearGradient(mx, my, mx + size, my + size);
          mGrad.addColorStop(0, "#e0f2fe");
          mGrad.addColorStop(1, "#bae6fd");
          ctx.fillStyle = mGrad;
          ctx.fillRect(mx, my, size, size);
          ctx.fillStyle = "#0284c7";
          ctx.font = "bold 28px Inter, sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText("未小羊", mx + size / 2, my + size / 2);
          ctx.textAlign = "left";
          ctx.textBaseline = "alphabetic";
        }

        const qrX = 140;
        const qrY = 1100;
        const qrSize = 160;
        const qrTextX = 340;
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(qrX - 8, qrY - 8, qrSize + 16, qrSize + 16);
        if (qrImage) {
          ctx.drawImage(qrImage, qrX, qrY, qrSize, qrSize);
        } else {
          ctx.fillStyle = "#e2e8f0";
          ctx.fillRect(qrX, qrY, qrSize, qrSize);
          ctx.fillStyle = "#475569";
          ctx.font = "600 20px Inter, sans-serif";
          ctx.fillText("二维码加载失败", qrX + 10, qrY + 78);
          ctx.font = "18px Inter, sans-serif";
          ctx.fillText("请直接访问域名", qrX + 16, qrY + 108);
        }
        ctx.fillStyle = "#0f172a";
        ctx.font = "600 28px Inter, sans-serif";
        ctx.fillText("扫码查看测试", qrTextX, 1135);
        ctx.fillStyle = "#64748b";
        ctx.font = "24px Inter, sans-serif";
        ctx.fillText(shareLandingUrl.replace(/^https?:\/\//i, ""), qrTextX, 1185);

        ctx.fillStyle = "#64748b";
        ctx.font = "24px Inter, sans-serif";
        ctx.fillText("WYTI v2 · 兴趣探索，仅供参考 · 标签以个人最高维为 100", 140, 1290);

        canvas.toBlob(blob => {
          if (!blob) {
            reject(new Error("生成图片失败"));
            return;
          }
          resolve(blob);
        }, "image/png");
      } catch (err) {
        reject(err);
      }
    });
  }

  window.generateShareImage = async function() {
    const result = lastResultData;
    const shareButton = document.getElementById("share-image-button");
    if (!result || shareButton?.disabled) return;
    if (shareButton) {
      shareButton.disabled = true;
      shareButton.innerHTML = "<i class=\"fas fa-spinner fa-spin mr-2\"></i>生成中...";
    }
    try {
      const blob = await buildShareImageBlob(result);
      if (lastResultData !== result) return;
      const filename = `WYTI-${Date.now()}.png`;
      try {
        const file = new File([blob], filename, { type: "image/png" });
        if (navigator.share && navigator.canShare?.({ files: [file] })) {
          await navigator.share({ title: "WYTI 专业支线任务卡", files: [file] });
          return;
        }
      } catch (error) {
        if (error.name === "AbortError") return;
      }
      downloadBlobAsFile(blob, filename);
      promptOpenWeChatFloatWindowPage();
    } catch (err) {
      console.error(err);
      alert("分享图生成失败，请稍后再试。");
    } finally {
      if (shareButton) {
        shareButton.disabled = false;
        shareButton.innerHTML = "<i class=\"fas fa-image mr-2\"></i>一键生成分享图";
      }
    }
  };

  function downloadBlobAsFile(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  // 仅用于调试分享图样式：不依赖答题流程，直接生成图片下载
  window.generateShareImageTest = async function(overrides = {}) {
    const mockResult = {
      resultType: "single",
      resultName: "软件工程",
      resultDesc: "你具备严谨的逻辑思维和抽象分析能力，善于用系统化方法解决复杂问题。",
      matchedDepts: ["软件工程"],
      scores: { M: 62, D: 78, P: 74, S: 86, V: 58 }
    };
    const testResult = {
      ...mockResult,
      ...overrides,
      scores: { ...mockResult.scores, ...(overrides.scores || {}) }
    };

    try {
      const blob = await buildShareImageBlob(testResult);
      const filename = `WYTI-test-${Date.now()}.png`;
      downloadBlobAsFile(blob, filename);
      return { ok: true, filename, result: testResult };
    } catch (err) {
      console.error("[WYTI Test] 分享图生成失败", err);
      return { ok: false, error: String(err) };
    }
  };

  // 调试用：手动检查 Supabase 历史均值接口是否可用
  window.debugShareAverageScores = async function() {
    const avg = await fetchAverageScoresFromSupabase();
    console.log("[WYTI Debug] historical average:", avg);
    return avg;
  };

  window.shareResults = async function() {
    if (!lastResultData) return;
    const text = `我在 WYTI 的探索方向是「${lastResultData.resultName}」（仅供参考）。`;
    try {
      if (navigator.share) return await navigator.share({ title: "WYTI", text, url: shareLandingUrl });
      await navigator.clipboard.writeText(text + " " + shareLandingUrl);
      alert("已复制结果和测试入口");
    } catch (error) {
      if (error.name !== "AbortError") window.prompt("复制结果和测试入口", text + " " + shareLandingUrl);
    }
  };

  // ==================== DOM 初始化 ====================
  document.addEventListener("DOMContentLoaded", function() {
    try {
      window.resetTest();
      const startBtn = document.getElementById("start-button");
      const prevBtn = document.getElementById("prev-button");
      const nextBtn = document.getElementById("next-button");
      const restartBtn = document.getElementById("restart-button");
      const shareImageBtn = document.getElementById("share-image-button");
      const shareBtn = document.getElementById("share-button");

      if (startBtn) {
        startBtn.addEventListener("click", () => {
          switchPage("welcome-page", "question-page");
          window.showQuestion(0);
        });
      }
      if (prevBtn) prevBtn.addEventListener("click", window.showPreviousQuestion);
      if (nextBtn) {
        nextBtn.addEventListener("click", () => {
          if (userAnswers[currentQuestionIndex] === null) {
            const container = document.getElementById("options-container");
            if (container) {
              container.style.animation = "none";
              container.offsetHeight;
              container.style.animation = "shake 0.4s ease-in-out";
            }
            return;
          }
          if (window.showNextQuestion()) {
            switchPage("question-page", "result-page");
            window.showResult();
          }
        });
      }
      if (restartBtn) {
        restartBtn.addEventListener("click", () => {
          switchPage("result-page", "welcome-page");
          window.resetTest();
        });
      }
      if (shareImageBtn) shareImageBtn.addEventListener("click", window.generateShareImage);
      if (shareBtn) shareBtn.addEventListener("click", window.shareResults);

      Promise.resolve(refreshVisitorCounter()).catch(() => {
        setVisitorCounterText("您是正在探索此测试的未小羊");
      });
    } catch (err) {
      console.error("[WYTI Init] 初始化失败", err);
    }
  });

  const shakeStyle = document.createElement("style");
  shakeStyle.textContent = `
    @keyframes shake {
      0%, 100% { transform: translateX(0); }
      25% { transform: translateX(-8px); }
      75% { transform: translateX(8px); }
    }`;
  document.head.appendChild(shakeStyle);

})();
