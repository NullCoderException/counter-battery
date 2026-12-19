import './style.css';
import { bootstrapApp, isAudioSoundboardRoute, mountAudioSoundboard } from './app';

const dioramaRoot = document.getElementById('diorama-root');
const hudRoot = document.getElementById('hud-root');

if (dioramaRoot && hudRoot) {
  if (isAudioSoundboardRoute(window.location.search)) {
    mountAudioSoundboard(hudRoot);
  } else {
    bootstrapApp(dioramaRoot, hudRoot);
  }
}
