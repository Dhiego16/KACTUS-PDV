import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import './index.css';

// Com code splitting, uma aba aberta durante um deploy pode tentar baixar
// um chunk com hash antigo (404). Recarrega uma vez para pegar a versão
// nova em vez de tela branca; a trava evita loop se o erro persistir.
window.addEventListener('vite:preloadError', (event) => {
  const KEY = 'pdv-preload-reload';
  const last = Number(sessionStorage.getItem(KEY) || 0);
  if (Date.now() - last > 30000) {
    sessionStorage.setItem(KEY, String(Date.now()));
    event.preventDefault();
    window.location.reload();
  }
});

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
