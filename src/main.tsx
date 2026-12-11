import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@xyflow/react/dist/style.css';
import './style.css';
import Studio from './Studio';

createRoot(document.getElementById('root')!).render(<StrictMode><Studio /></StrictMode>);
