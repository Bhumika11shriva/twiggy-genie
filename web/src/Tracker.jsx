import { useEffect, useState } from 'react';
import { stream } from './api.js';

export default function Tracker({ id }) {
  const [order, setOrder] = useState(null);
  useEffect(() => {
    let alive = true;
    stream(`/orders/${id}/events`, (_e, data) => alive && setOrder(data)).catch(() => {});
    return () => { alive = false; };
  }, [id]);
  if (!order) return null;
  return (
    <p className="order">
      #{order.order_id} · ₹{order.total}<span className="status">{order.status.replaceAll('_', ' ')}</span>
    </p>
  );
}
