import plugin from 'tailwindcss/plugin';

export default plugin(({ addUtilities }) => {
  addUtilities({ '.tracking-brand': { 'letter-spacing': '0.08em' } });
});
