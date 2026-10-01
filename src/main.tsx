import React from 'react';
import { createRoot } from 'react-dom/client';
import { Amplify } from 'aws-amplify';
import { App } from './App';
import './style.css';

export type Config = { apiUrl: string; userPoolId: string; userPoolClientId: string };
async function start() {
  let config: Config | undefined;
  try {
    const response = await fetch('/config.json', { cache: 'no-store' });
    if (response.ok) {
      const value = await response.json();
      if (value.apiUrl && value.userPoolId && value.userPoolClientId) config = value;
    }
  } catch { /* A local preview works before AWS is deployed. */ }
  const root = createRoot(document.getElementById('root')!);
  if (!config && !import.meta.env.DEV) {
    root.render(<main className="auth"><h1>One moment.</h1><p role="alert">The app configuration could not be loaded. Please refresh, or check that the site deployment finished successfully.</p><button onClick={() => window.location.reload()}>Try again</button></main>);
    return;
  }
  if (config) Amplify.configure({ Auth: { Cognito: { userPoolId: config.userPoolId, userPoolClientId: config.userPoolClientId } } });
  root.render(<React.StrictMode><App config={config} /></React.StrictMode>);
}
void start();
