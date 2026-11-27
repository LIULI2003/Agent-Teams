/**
 * 头像组件（从 main.jsx 抽出，2026-11-22）
 *
 * 为什么先抽它们：`Avatar` / `GroupAvatar` 是零依赖的叶子组件（只用到 useState），
 * 在 main.jsx（13k 行、60+ 组件）里被几十处引用。抽出来不会牵动任何状态或 hook 顺序，
 * 是验证"按域拆组件"这条路是否安全的最小样本。
 */
import { useEffect, useState } from "react";

/** 单个成员头像：有联网抓到的图标就显示图标，没有则退回首字母 */
export function Avatar({ name, src, big }) {
  const [bad, setBad] = useState(false);
  useEffect(() => setBad(false), [src]);
  const ok = src && !bad;
  return (
    <span className={"avatar" + (big ? " big" : "") + (ok ? " img" : "")}>
      {ok ? (
        <img
          src={src}
          alt={name || ""}
          draggable={false}
          loading="lazy"
          decoding="async"
          onError={() => setBad(true)}
        />
      ) : (
        (name || "?").trim().charAt(0).toUpperCase()
      )}
    </span>
  );
}

/**
 * 群聊头像：按微信规则用成员头像拼图（1 单图 / 2 并排 / 3 上一下二 / 4 田字）
 *
 * 2026-11-09：最多拼 4 个（2×2）。以前取 9 个拼 3 列，
 * 在 26px 的小尺寸下每个格子只剩 8px，看不清是谁，还显得脏。
 */
export function GroupAvatar({ members = [], size = 36 }) {
  const list = (members || []).filter(Boolean).slice(0, 4);
  if (!list.length) return <span className="chat-ava sm">#</span>;
  if (list.length === 1) {
    return (
      <span className="g-ava one" style={{ width: size, height: size }}>
        <span className="g-cell solo">
          <Avatar name={list[0].name} src={list[0].avatar} />
        </span>
      </span>
    );
  }
  return (
    <span
      className="g-ava"
      style={{ width: size, height: size, gridTemplateColumns: "repeat(2, 1fr)" }}
    >
      {list.map((m, i) => (
        <span className="g-cell" key={(m.name || "") + i}>
          <Avatar name={m.name} src={m.avatar} />
        </span>
      ))}
    </span>
  );
}
