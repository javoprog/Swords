import './style.css';
import { Game } from './game/Game.js';

const game = new Game(document.getElementById('app'), document.getElementById('hud'));
game.start();

if (import.meta.env.DEV) {
  // Console / automation handle, e.g. __swords.input.inject({ dx: 40, buttons: { 0: true } }).
  window.__swords = game;
}
