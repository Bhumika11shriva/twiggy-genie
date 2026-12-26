import { useEffect, useRef, useState } from 'react';
import { api, stream } from './api.js';
import Tracker from './Tracker.jsx';

const EMPTY = { items: [], total: 0, warnings: [] };

export default function Chat({ user, onLogout }) {
  const [log, setLog] = useState([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [cart, setCart] = useState(EMPTY);
  const [orderIds, setOrderIds] = useState([]);
  const end = useRef(null);
  const add = (entry) => setLog((l) => [...l, entry]);
  const refreshCart = () => api('/cart').then(setCart).catch(() => {});

  useEffect(() => {
    refreshCart();
    api('/orders').then((o) => setOrderIds(o.slice(0, 3).map((x) => x.order_id))).catch(() => {});
  }, []);
  useEffect(() => { end.current?.scrollIntoView({ behavior: 'smooth' }); }, [log]);

  function onEvent(event, data) {
    if (event === 'tool_call') add({ kind: 'tool', name: data.name, args: data.args });
    if (event === 'tool_result') {
      add({ kind: 'result', name: data.name, ok: data.ok, data: data.data });
      refreshCart();
      if (data.data?.placed) setOrderIds((ids) => [data.data.order.order_id, ...ids]);
    }
    if (event === 'done') { add({ kind: 'genie', text: data.reply }); setConfirm(data.awaiting_confirmation); }
    if (event === 'error') add({ kind: 'genie', text: `Error: ${data.message}` });
  }

  async function send(message) {
    if (!message.trim() || busy) return;
    setBusy(true);
    setConfirm(false);
    setText('');
    add({ kind: 'user', text: message });
    try {
      await stream('/chat', onEvent, { method: 'POST', body: { message } });
    } catch (e) {
      add({ kind: 'genie', text: `Error: ${e.message}` });
    }
    setBusy(false);
    refreshCart();
  }

  async function newChat() {
    await api('/chat', 'DELETE');
    await api('/cart', 'DELETE').then(setCart);
    setLog([]);
    setConfirm(false);
  }

  return (
    <div className="layout">
      <header>
        <strong>Twiggy Genie</strong>
        <span>{user.city} · {user.diet}{user.allergens.length > 0 && ` · no ${user.allergens.join(', ')}`}</span>
        <button className="link" disabled={busy} onClick={newChat}>New chat</button>
        <button className="link" onClick={onLogout}>Log out</button>
      </header>

      <main>
        <div className="log">
          {log.length === 0 && <p className="hint">Try: “order something spicy under 300 that arrives in 30 minutes”</p>}
          {log.map((m, i) => {
            if (m.kind === 'tool') {
              return <details key={i} className="trace"><summary>→ {m.name}</summary><pre>{JSON.stringify(m.args, null, 2)}</pre></details>;
            }
            if (m.kind === 'result') {
              return (
                <details key={i} className={`trace ${m.ok ? '' : 'error'}`}>
                  <summary>{m.ok ? '✓' : '✗'} {m.name}{!m.ok && `: ${m.data.error}`}</summary>
                  <pre>{JSON.stringify(m.data, null, 2)}</pre>
                </details>
              );
            }
            return <div key={i} className={`bubble ${m.kind}`}>{m.text}</div>;
          })}
          {busy && <p className="hint">Genie is working…</p>}
          <div ref={end} />
        </div>
        {confirm && <button className="confirm" onClick={() => send('yes')}>Yes, place the order</button>}
        <form className="composer" onSubmit={(e) => { e.preventDefault(); send(text); }}>
          <input aria-label="Message" value={text} onChange={(e) => setText(e.target.value)} placeholder="What would you like to eat?" />
          <button disabled={busy}>Send</button>
        </form>
      </main>

      <aside>
        <h2>Cart</h2>
        {cart.items.length === 0 ? <p className="hint">Empty</p> : (
          <>
            <p><strong>{cart.restaurant_name}</strong></p>
            <ul>{cart.items.map((i) => <li key={i.dish_id}>{i.quantity} × {i.name}<span>₹{i.line_total}</span></li>)}</ul>
            <p className="total">Total<span>₹{cart.total}</span></p>
            <p className="hint">About {cart.eta_minutes} min</p>
            {cart.warnings.map((w) => <p key={w} className="error">{w}</p>)}
          </>
        )}
        {orderIds.length > 0 && <h2>Orders</h2>}
        {orderIds.map((id) => <Tracker key={id} id={id} />)}
      </aside>
    </div>
  );
}
