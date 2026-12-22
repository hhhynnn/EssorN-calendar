// Each theme supplies the stripe, background, title, time, hover background/time and completed background/stripe.
const paint = (stripe: string, wash: string, ink: string, time: string, hover: string, hoverTime: string, done: string, doneBar: string) =>
  ({ stripe, wash, ink, time, hover, hoverTime, done, doneBar });

export const palettes = [
  { id: 'violet', en: 'Wisteria', zh: '藤紫',
    light: paint('#9B7BD8', '#F1EAFD', '#604391', '#765DA0', '#E9E0FA', '#71589D', '#F9F7FE', '#D7CAEF'),
    dark:  paint('#B29ADE', '#3E3D54', '#D7CAEE', '#B0A7C6', '#4C4865', '#C2B7D8', '#2F3142', '#5D5679') },
  { id: 'blue', en: 'Cornflower', zh: '晴空蓝',
    light: paint('#618BDA', '#E7EFFF', '#244B88', '#4B6B9D', '#DBE6FC', '#45669A', '#F5F9FF', '#C0D1F0'),
    dark:  paint('#83A8DF', '#364054', '#BFD2EE', '#9DADC6', '#3F4C65', '#ADBED8', '#2C3242', '#4B5C7A') },
  { id: 'teal', en: 'Teal', zh: '松石绿',
    light: paint('#44AA98', '#E0F4F0', '#216E64', '#2E776D', '#D2EDE8', '#287269', '#F3FBF9', '#B4DDD6'),
    dark:  paint('#66B9AA', '#31434B', '#AFDBD3', '#91B4B0', '#375156', '#9EC6C0', '#2A333E', '#3F6364') },
  { id: 'apricot', en: 'Apricot', zh: '杏橙',
    light: paint('#DA945B', '#FFF0DF', '#8D5324', '#976238', '#FCE8D3', '#945D31', '#FFF9F2', '#F0D4BD'),
    dark:  paint('#ECAB73', '#494041', '#F5D3B6', '#C5AC99', '#5D4D47', '#DCBFA7', '#33323A', '#755D4E') },
  { id: 'coral', en: 'Coral', zh: '珊瑚红',
    light: paint('#DD7773', '#FDEAE8', '#963F40', '#A25455', '#FAE0DD', '#9E4E4F', '#FEF7F6', '#F1C9C7'),
    dark:  paint('#F29691', '#4A3D46', '#F8C8C6', '#CAA5A6', '#5E484F', '#E1B7B6', '#34313C', '#77555A') },
  { id: 'rose', en: 'Rose', zh: '蔷薇粉',
    light: paint('#CB71A0', '#FBE9F3', '#8A3865', '#9A547B', '#F7DEEC', '#964C74', '#FDF6FA', '#EAC6D9'),
    dark:  paint('#E792BD', '#483C4E', '#F3C6DD', '#C6A3B8', '#5B465B', '#DAB3C9', '#333140', '#73536C') },
  { id: 'indigo', en: 'Indigo', zh: '靛蓝',
    light: paint('#7477C5', '#EBECFC', '#444887', '#62659A', '#E0E1F7', '#5C6097', '#F7F7FE', '#C7C9E8'),
    dark:  paint('#A3A6EF', '#3C4057', '#CFD1F7', '#AAACCD', '#484C69', '#BBBDE0', '#2E3243', '#575B80') },
  { id: 'sky', en: 'Lake', zh: '湖蓝',
    light: paint('#409FC2', '#E1F3FB', '#20607C', '#3B738C', '#D3EBF6', '#346E88', '#F3FAFD', '#B3D9E7'),
    dark:  paint('#71BFDD', '#334454', '#B5DEED', '#94B4C3', '#3A5364', '#A5CAD9', '#2B3442', '#436579') },
  { id: 'leaf', en: 'Leaf', zh: '草木绿',
    light: paint('#77A45D', '#EAF5E4', '#416A2E', '#527741', '#E0EED8', '#4B7138', '#F7FBF4', '#C9DBBE'),
    dark:  paint('#A3C887', '#3C4645', '#CFE2C1', '#A6B6A0', '#48564D', '#BBCCB0', '#2E353C', '#576956') },
  { id: 'honey', en: 'Honey', zh: '蜜金',
    light: paint('#C49B3C', '#FFF4D6', '#805D17', '#8A6A2A', '#FAECC8', '#866523', '#FFFBEF', '#E7D7B1'),
    dark:  paint('#E6BF65', '#48443E', '#F2DEAF', '#C1B392', '#5B5343', '#D9C8A0', '#333439', '#726549') },
  { id: 'clay', en: 'Clay', zh: '陶棕',
    light: paint('#AF8067', '#F6EDE7', '#754B35', '#886451', '#F0E3DB', '#835D49', '#FBF8F5', '#DFCCC2'),
    dark:  paint('#D6A488', '#453F45', '#EAD0C1', '#BDAAA1', '#564B4D', '#D2BCB0', '#32323C', '#6C5A57') },
  { id: 'slate', en: 'Slate', zh: '岩灰',
    light: paint('#8190A6', '#EBEFF5', '#44556D', '#5E6D81', '#E1E6EE', '#57667C', '#F7F9FB', '#CDD3DB'),
    dark:  paint('#AAB7CC', '#3D4351', '#D3DAE4', '#ABB1BC', '#4A5160', '#BEC5CF', '#2F3341', '#5A6272') },
] as const;

export type Palette = typeof palettes[number];
export type PaletteId = Palette['id'];
export const lookupPalette = (id: unknown) => palettes.find(p => p.id === id);

export function applyPalette(card: HTMLElement, palette: Palette) {
  const { light, dark } = palette;
  for (const key of Object.keys(light) as (keyof typeof light)[]) {
    card.style.setProperty('--ecn-p-' + key, 'light-dark(' + light[key] + ', ' + dark[key] + ')');
  }
}
