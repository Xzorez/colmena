import { useEffect, useRef } from "react";
import { Terminal as XTerm } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { api, onPty } from "./api";
import { onTheme, terminalTheme, themeFont } from "./theme";


export function Terminal({ id, live }: { id: string; live: boolean }) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const term = new XTerm({
      theme: terminalTheme(),
      fontFamily: themeFont(),
      fontSize: 12,
      lineHeight: 1.15,
      scrollback: 8000,
      cursorBlink: true,
      allowProposedApi: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host.current!);

    let ready = false;
    const off = onPty(id, (data) => {
      if (ready) term.write(data);
    });
    api.ptySnapshot(id).then((text) => {
      term.write(text);
      ready = true;
    });
    const sub = term.onData((data) => api.ptyWrite(id, data));

    const resize = () => {
      try {
        fit.fit();
        api.ptyResize(id, term.cols, term.rows);
      } catch {
        /* hidden */
      }
    };
    const offTheme = onTheme(() => {
      term.options.theme = terminalTheme();
      term.options.fontFamily = themeFont();
      resize();
    });
    const ro = new ResizeObserver(() => requestAnimationFrame(resize));
    ro.observe(host.current!);
    resize();

    return () => {
      off();
      offTheme();
      sub.dispose();
      ro.disconnect();
      term.dispose();
    };
  }, [id]);

  return <div className={"xterm-host" + (live ? "" : " ended")} ref={host} />;
}
