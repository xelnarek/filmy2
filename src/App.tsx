import React from 'react';
import { ToastProvider } from './components/common/ToastContext';
import { StudioApp } from './components/StudioApp';
import { ErrorBoundary } from './components/common/ErrorBoundary';

export function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <StudioApp />
      </ToastProvider>
    </ErrorBoundary>
  );
}

export default App;
