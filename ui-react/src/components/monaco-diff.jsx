import React, { useEffect, useRef } from "react";
import * as monaco from "monaco-editor/editor/editor.main";
import { defineAgentTeamsTheme } from "../monaco/theme.js";
import { monacoLanguage } from "../monaco/languages.js";

/**
 * 并排 diff（2026-12-22）
 *
 * 用 Monaco 的 DiffEditor 画左右两栏（HEAD 版本 vs 工作区当前版本）。
 * 以前文件区的差异视图是自绘的 unified diff —— 只能一行行对着看，
 * 改了什么要来回扫；并排看就一眼能对上。
 *
 * 两侧正文由后端 ideGitDiff 给（original / modified），
 * 这里只负责摆 Monaco，不碰文件系统。
 */
export function MonacoDiff({ original = "", modified = "", path = "", readOnly = true }) {
  const hostRef = useRef(null);
  const diffRef = useRef(null);
  const modelsRef = useRef([]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;

    const theme = defineAgentTeamsTheme(monaco);
    const originalModel = monaco.editor.createModel(original, monacoLanguage(path) || "plaintext");
    const modifiedModel = monaco.editor.createModel(modified, monacoLanguage(path) || "plaintext");
    modelsRef.current = [originalModel, modifiedModel];

    const diff = monaco.editor.createDiffEditor(host, {
      readOnly,
      renderSideBySide: true,
      originalEditable: false,
      automaticLayout: true,
      theme,
      scrollBeyondLastLine: false,
      renderOverviewRuler: false,
      minimap: { enabled: false },
      fontSize: 12.5,
      lineHeight: 19,
      renderIndicators: true,
    });
    diffRef.current = diff;
    diff.setModel({ original: originalModel, modified: modifiedModel });

    return () => {
      try {
        diff.dispose();
      } catch {
        /* ignore */
      }
      diffRef.current = null;
      for (const m of modelsRef.current) {
        try {
          m.dispose();
        } catch {
          /* ignore */
        }
      }
      modelsRef.current = [];
    };
    // original / modified 变了要重建（model 是一次性的）
  }, [original, modified, path, readOnly]);

  return <div className="fws-diff-editor" ref={hostRef} />;
}

export default MonacoDiff;
