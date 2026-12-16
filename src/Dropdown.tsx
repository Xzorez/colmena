import { useEffect, useRef, useState } from "react";

/** Themed replacement for <select>: WebKitGTK draws native popups with the GTK theme. */
export function Dropdown({
  value,
  options,
  onChange,
}: {
  value: string;
  options: [string, string][];
  onChange: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const current = options.find(([k]) => k === value);

  useEffect(() => {
    if (!open) return;
    setCursor(Math.max(0, options.findIndex(([k]) => k === value)));
    const close = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  const pick = (k: string) => {
    onChange(k);
    setOpen(false);
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (!open) {
      if (["Enter", " ", "ArrowDown", "ArrowUp"].includes(e.key)) {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (e.key === "Escape") setOpen(false);
    else if (e.key === "ArrowDown") setCursor((c) => (c + 1) % options.length);
    else if (e.key === "ArrowUp") setCursor((c) => (c - 1 + options.length) % options.length);
    else if (e.key === "Enter" || e.key === " ") pick(options[cursor][0]);
    else return;
    e.preventDefault();
  };

  return (
    <div className={"dropdown" + (open ? " open" : "")} ref={root}>
      <button type="button" className="dropdown-btn" onClick={() => setOpen((o) => !o)} onKeyDown={onKey}>
        <span>{current?.[1] ?? value}</span>
        <span className="chevron">▾</span>
      </button>
      {open && (
        <div className="dropdown-menu" onClick={(e) => e.preventDefault()}>
          {options.map(([k, label], i) => (
            <div
              key={k}
              className={"dropdown-item" + (k === value ? " selected" : "") + (i === cursor ? " cursor" : "")}
              onMouseEnter={() => setCursor(i)}
              onMouseDown={(e) => {
                e.preventDefault();
                pick(k);
              }}
              onClick={(e) => e.preventDefault()}
            >
              {label}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
