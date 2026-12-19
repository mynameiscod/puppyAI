import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/onest';
import 'bootstrap/dist/css/bootstrap.min.css';
import './styles/app.css';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { App } from './App';

createRoot(document.getElementById('root')!).render(<BrowserRouter><App /></BrowserRouter>);
