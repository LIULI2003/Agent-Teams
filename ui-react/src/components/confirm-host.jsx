/**
 * 主题化弹窗的 React 宿主（2026-11-22 从 main.jsx 抽出）
 *
 * 分别渲染 confirm / prompt 两个弹窗，并把自己注册到 lib/confirm.js 的 listener。
 * 内容逐字复制自 main.jsx（原 ConfirmHost 68-90 行、PromptHost 99-140 行）。
 */
import { useEffect, useRef, useState } from "react";
import { bindConfirmListener, bindPromptListener } from "../lib/confirm.js";

/** 确认弹窗宿主：appConfirm(msg) → 用户点确定 / 取消 */
export function ConfirmHost() {
  const [box, setBox] = useState(null);
  useEffect(() => {
    return bindConfirmListener(({ msg, resolve }) => setBox({ msg, resolve }));
  }, []);
  const answer = (v) => {
    if (box) box.resolve(v);
    setBox(null);
  };
  return (
    <div className={"dlg-mask" + (box ? " on" : "")} onClick={() => answer(false)}>
      <div className="dlg" role="dialog" onClick={(e) => e.stopPropagation()}>
        <div className="dlg-msg">{box?.msg}</div>
        <div className="dlg-btns">
          <button className="dlg-btn" onClick={() => answer(false)}>取消</button>
          <button className="dlg-btn danger" onClick={() => answer(true)}>确定</button>
        </div>
      </div>
    </div>
  );
}

/** 输入弹窗宿主：appPrompt(title, value) → 用户输入后确定 / 取消 */
export function PromptHost() {
  const [box, setBox] = useState(null);
  const [value, setValue] = useState("");
  const inputRef = useRef(null);
  useEffect(() => {
    return bindPromptListener(({ title, value: initial, resolve }) => {
      setBox({ title, resolve });
      setValue(String(initial || ""));
    });
  }, []);
  useEffect(() => {
    if (box) inputRef.current?.focus();
  }, [box]);
  const answer = (ok) => {
    if (box) box.resolve(ok ? value : null);
    setBox(null);
  };
  return (
    <div className={"dlg-mask" + (box ? " on" : "")} onClick={() => answer(false)}>
      <div className="dlg" role="dialog" onClick={(e) => e.stopPropagation()}>
        <div className="dlg-msg">{box?.title}</div>
        <input
          ref={inputRef}
          className="dlg-input"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") answer(true);
            if (e.key === "Escape") answer(false);
          }}
        />
        <div className="dlg-btns">
          <button className="dlg-btn" onClick={() => answer(false)}>取消</button>
          <button className="dlg-btn" onClick={() => answer(true)}>确定</button>
        </div>
      </div>
    </div>
  );
}
