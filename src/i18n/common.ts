import type { Messages } from './index.ts';

/** Shared keys: agent states (used by the 3D scene, sidebar and panels). */
export const commonMessages: Messages = {
  en: {
    'state.available': 'Available',
    'state.working': 'Working',
    'state.waiting': 'Waiting',
    'state.done': 'Done',
    'state.error': 'Error',
    'state.disconnected': 'Disconnected',
    'state.unknown': 'Unknown',
    'demo.badge': 'ESCRITÓRIO KAPINHA — EQUIPA ONLINE',
    'brand.name': 'Escritório Kapinha',
    'brand.slogan': 'A tua equipa. O teu escritório 3D.',
  },
  'pt-BR': {
    'state.available': 'pronto',
    'state.working': 'a trabalhar',
    'state.waiting': 'à espera de mim',
    'state.done': 'a reportar',
    'state.error': 'erro',
    'state.disconnected': 'desligado',
    'state.unknown': 'desconhecido',
    'demo.badge': 'ESCRITÓRIO KAPINHA — EQUIPA ONLINE',
    'brand.name': 'Escritório Kapinha',
    'brand.slogan': 'A tua equipa. O teu escritório 3D.',
  },
};
