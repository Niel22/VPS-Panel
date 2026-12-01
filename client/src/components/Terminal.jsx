import { useEffect, useRef } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { getSocket } from '../lib/socket.js';

const THEME = {
  background: '#0b0e14',
  foreground: '#d6dbe5',
  cursor: '#4f8cff',
  selectionBackground: '#2a3a5a',
  black: '#1b1f2a', red: '#f87171', green: '#4ade80', yellow: '#facc15',
  blue: '#60a5fa', magenta: '#c084fc', cyan: '#22d3ee', white: '#d6dbe5',
  brightBlack: '#5b6478', brightRed: '#fca5a5', brightGreen: '#86efac', brightYellow: '#fde047',
  brightBlue: '#93c5fd', brightMagenta: '#d8b4fe', brightCyan: '#67e8f9', brightWhite: '#ffffff',
};

// One interactive shell on a server. Stays mounted while hidden so the
// session keeps running when you switch tabs.
export default function Terminal({ serverId, termId, visible, connected }) {
  const hostRef = useRef(null);
  const termRef = useRef(null);
  const fitRef = useRef(null);
  const stateRef = useRef('idle'); // idle | opening | open | closed

  useEffect(() => {
    const socket = getSocket();
    const term = new XTerm({
      theme: THEME,
      fontFamily: '"JetBrains Mono", "Fira Code", ui-monospace, Menlo, Consolas, monospace',
      fontSize: 13.5,
      lineHeight: 1.15,
      cursorBlink: true,
      scrollback: 5000,
      allowProposedApi: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.loadAddon(new WebLinksAddon());
    term.open(hostRef.current);
    termRef.current = term;
    fitRef.current = fit;

    // Every shell session gets its own id, so output from an old session
    // can never leak into a new one.
    let sid = null;
    const open = () => {
      if (stateRef.current === 'opening' || stateRef.current === 'open') return;
      stateRef.current = 'opening';
      try { fit.fit(); } catch { /* hidden */ }
      sid = `${termId}:${Math.random().toString(36).slice(2, 10)}`;
      const mine = sid;
      socket.emit('term:open', { serverId, termId: sid, cols: term.cols, rows: term.rows }, (res) => {
        if (mine !== sid) return;
        if (res?.error) {
          stateRef.current = 'closed';
          term.write(`\r\n\x1b[31m${res.error}\x1b[0m\r\n\x1b[90mPress any key to retry.\x1b[0m\r\n`);
        } else {
          stateRef.current = 'open';
          term.focus();
        }
      });
    };

    const onData = ({ termId: id, data }) => id === sid && term.write(data);
    const onExitMsg = ({ termId: id }) => {
      if (id !== sid) return;
      stateRef.current = 'closed';
      term.write('\r\n\x1b[90m[session closed — press any key to start a new one]\x1b[0m\r\n');
    };
    socket.on('term:data', onData);
    socket.on('term:exit', onExitMsg);

    term.onData((data) => {
      if (stateRef.current === 'open') socket.emit('term:input', { termId: sid, data });
      else if (stateRef.current === 'closed') open();
    });
    term.onResize(({ cols, rows }) => {
      if (stateRef.current === 'open') socket.emit('term:resize', { termId: sid, cols, rows });
    });

    const ro = new ResizeObserver(() => {
      if (hostRef.current?.offsetWidth) {
        try { fit.fit(); } catch { /* ignore */ }
      }
    });
    ro.observe(hostRef.current);

    // If the socket reconnects, the old shell is gone on the server side.
    const onReconnect = () => {
      if (stateRef.current === 'open') {
        stateRef.current = 'closed';
        term.write('\r\n\x1b[90m[connection reset — press any key to reconnect]\x1b[0m\r\n');
      }
    };
    socket.io.on('reconnect', onReconnect);

    open();

    return () => {
      ro.disconnect();
      socket.off('term:data', onData);
      socket.off('term:exit', onExitMsg);
      socket.io.off('reconnect', onReconnect);
      if (sid) socket.emit('term:close', { termId: sid });
      sid = null;
      term.dispose();
    };
  }, [serverId, termId]);

  // Server came back after a disconnect → mark the shell as closed so a key press reopens it.
  useEffect(() => {
    if (!connected && stateRef.current === 'open') stateRef.current = 'closed';
  }, [connected]);

  useEffect(() => {
    if (visible) {
      requestAnimationFrame(() => {
        try { fitRef.current?.fit(); } catch { /* ignore */ }
        termRef.current?.focus();
      });
    }
  }, [visible]);

  return <div ref={hostRef} className="h-full w-full bg-[#0b0e14] p-2" style={{ display: visible ? 'block' : 'none' }} />;
}
