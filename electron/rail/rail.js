/* ================================================================
   面板入口悬浮窗的前端逻辑（2026-12-24）

   这个页面什么都不管，只做两件事：
     ① 点按钮 → 把动作发给主进程（rail:action）→ 主进程转给主窗口 → 主窗口切面板；
     ② 收主进程推过来的状态（rail:state）→ 高亮当前页面 / 置灰外部编辑器按钮。

   状态载荷：
     { active: "files"|"browser"|"terminal"|"board"|"",
       debugOpen: bool, canOpenEditor: bool, editorLabel: string, editorMsg: string }
   ================================================================ */
(function () {
  var api = (window.agentTeams && window.agentTeams.rail) || null;
  var editorTimer = null;

  function editorTitle(state) {
    return state.editorLabel
      ? "用 " + state.editorLabel + " 打开当前文件"
      : "用外部编辑器打开当前文件";
  }

  /** 挑好外部编辑器之后，按钮换成一枚浅灰 chip + 编辑器首字母（参考图那个 "L"）。 */
  function editorLetter(state) {
    var label = (state && state.editorLabel) || "";
    var m = label.trim().match(/[\p{L}\p{N}]/u);
    return m ? m[0].toUpperCase() : "";
  }

  function send(act) {
    try {
      if (api && api.action) api.action(act);
    } catch (e) {
      /* 通道断了就什么都不做：浮窗不该把主窗口带崩 */
    }
  }

  function apply(state) {
    state = state || {};

    var btns = document.querySelectorAll("[data-act]");
    for (var i = 0; i < btns.length; i++) {
      var btn = btns[i];
      var act = btn.getAttribute("data-act");
      btn.classList.toggle("on", act === state.active);
      if (act === "debug") {
        btn.classList.toggle("on", !!state.debugOpen);
      }
      if (act === "editor") {
        btn.disabled = !state.canOpenEditor;
        btn.title = editorTitle(state);
        // 挑好外部编辑器 → 图标换成首字母 chip；没挑好就退回普通图标。
        var letter = editorLetter(state);
        var letterEl = btn.querySelector(".rail-letter");
        if (letterEl) letterEl.textContent = letter;
        btn.classList.toggle("has-letter", !!letter);
        btn.setAttribute("aria-label", editorTitle(state));
        // 外部编辑器那条提示原来是个浮在卡片旁边的 toast；浮窗只有几十像素宽，
        // toast 会被窗口裁掉，改成把消息顶到按钮的 title 上，几秒后恢复。
        if (state.editorMsg) {
          btn.title = state.editorMsg;
          if (editorTimer) clearTimeout(editorTimer);
          editorTimer = setTimeout((function (b, s) {
            return function () {
              b.title = editorTitle(s);
            };
          })(btn, state), 5000);
        }
      }
    }
  }

  var btns = document.querySelectorAll("[data-act]");
  for (var i = 0; i < btns.length; i++) {
    (function (btn) {
      btn.addEventListener("click", function () {
        send(btn.getAttribute("data-act"));
      });
    })(btns[i]);
  }

  if (api && api.onState) api.onState(apply);
  apply({});
})();
