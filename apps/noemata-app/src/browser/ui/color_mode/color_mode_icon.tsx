import { LuMoon, LuSun } from 'react-icons/lu';
import { useColorMode } from './use_color_mode.ts';

export function ColorModeIcon() {
  const { colorMode } = useColorMode();
  return colorMode === 'dark' ? <LuMoon /> : <LuSun />;
}
