import { useState } from 'react';
import { api } from './api.js';

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const ALLERGENS = ['peanut', 'gluten', 'tree_nut', 'dairy', 'soy', 'shellfish', 'egg'];

export default function Auth({ onUser }) {
  const [isSignup, setSignup] = useState(false);
  const [form, setForm] = useState({ email: '', password: '', address: '', city: 'Bengaluru', diet: 'veg', budget: '', allergens: [] });
  const [error, setError] = useState('');
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const toggle = (a) => setForm({
    ...form,
    allergens: form.allergens.includes(a) ? form.allergens.filter((x) => x !== a) : [...form.allergens, a],
  });

  async function submit(e) {
    e.preventDefault();
    setError('');
    try {
      const { token, user } = await api(`/auth/${isSignup ? 'signup' : 'login'}`, 'POST', form);
      localStorage.setItem('token', token);
      onUser(user);
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <form className="auth" onSubmit={submit}>
      <h1>Twiggy Genie</h1>
      <label>Email<input type="email" required value={form.email} onChange={set('email')} /></label>
      <label>Password<input type="password" required minLength={8} value={form.password} onChange={set('password')} /></label>
      {isSignup && (
        <>
          <label>Address<input required value={form.address} onChange={set('address')} /></label>
          <label>City<select value={form.city} onChange={set('city')}>{CITIES.map((c) => <option key={c}>{c}</option>)}</select></label>
          <label>Diet
            <select value={form.diet} onChange={set('diet')}>
              {['veg', 'jain', 'eggetarian', 'nonveg'].map((d) => <option key={d}>{d}</option>)}
            </select>
          </label>
          <label>Default budget (₹)<input type="number" min="1" value={form.budget} onChange={set('budget')} /></label>
          <fieldset>
            <legend>Allergens</legend>
            {ALLERGENS.map((a) => (
              <label key={a} className="check">
                <input type="checkbox" checked={form.allergens.includes(a)} onChange={() => toggle(a)} /> {a.replace('_', ' ')}
              </label>
            ))}
          </fieldset>
        </>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <button>{isSignup ? 'Create account' : 'Log in'}</button>
      <button type="button" className="link" onClick={() => setSignup(!isSignup)}>
        {isSignup ? 'I already have an account' : 'Create a new account'}
      </button>
    </form>
  );
}
