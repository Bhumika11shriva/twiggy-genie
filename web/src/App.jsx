import { useEffect, useState } from 'react';
import { api } from './api.js';
import Auth from './Auth.jsx';
import Chat from './Chat.jsx';

export default function App() {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(Boolean(localStorage.getItem('token')));

  useEffect(() => {
    if (!loading) return;
    api('/me').then(setUser).catch(() => localStorage.removeItem('token')).finally(() => setLoading(false));
  }, []);

  const logout = () => { localStorage.removeItem('token'); setUser(null); };
  if (loading) return <p className="center">Loading…</p>;
  return user ? <Chat user={user} onLogout={logout} /> : <Auth onUser={setUser} />;
}
