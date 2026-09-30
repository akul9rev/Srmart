/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        'off-white': '#F7F7F5',
        'dark-green': '#3F7700',
        'green': '#70D100',
        'dark-grey': '#535353',
        'card-bg': '#171914',
        'dark-bg': '#0f110d',
      },
      fontFamily: {
        supreme: ['Supreme', 'sans-serif'],
        unica: ['"Unica One"', 'cursive', 'sans-serif'],
      },
      borderRadius: {
        'card': '16px',
        'pill': '39px',
      }
    },
  },
  plugins: [],
}
