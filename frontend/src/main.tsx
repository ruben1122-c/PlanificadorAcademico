import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles/app.css";

// Confirmation returns to the existing password login. Discard any provider session in the URL.
if (window.location.pathname === "/iniciar-sesion" && window.location.hash) {
  window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
