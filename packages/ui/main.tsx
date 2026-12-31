import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { createMcpAppBridge } from './bridge/mcp-app-bridge';
import { getHostDescriptor } from '../core/server/host-types';
import './styles.css';

const host = getHostDescriptor(document.documentElement.dataset.workstreamHost);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App bridge={createMcpAppBridge({ hostId: host.id })} />
  </React.StrictMode>
);
