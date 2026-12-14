import './style.css';
import { bootstrapApp } from './app';

const dioramaRoot = document.getElementById('diorama-root');
const hudRoot = document.getElementById('hud-root');

if (dioramaRoot && hudRoot) {
  bootstrapApp(dioramaRoot, hudRoot);
}
