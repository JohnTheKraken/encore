import { CHARACTER_LIST } from '../data/characters';

export class SpriteBank {
  private images = new Map<string, HTMLImageElement>();

  constructor() {
    if (typeof Image === 'undefined') return;
    const urls = new Set<string>([
      './sprites/units/pickup_heal.png',
      './sprites/units/pickup_xp_blue.png',
      './sprites/units/pickup_xp_gold.png',
      './sprites/fx/circle_01.png',
      './sprites/fx/circle_03.png',
      './sprites/fx/magic_03.png',
      './sprites/fx/slash_01.png',
      './sprites/fx/star_04.png',
      './sprites/fx/spark_02.png',
      './sprites/fx/twirl_02.png',
    ]);

    for (const char of CHARACTER_LIST) {
      urls.add(char.sprites.hero);
      urls.add(char.sprites.static);
      urls.add(char.sprites.brute);
      urls.add(char.sprites.dasher);
      urls.add(char.sprites.caster);
      urls.add(char.sprites.boss);
    }

    for (const url of urls) {
      const img = new Image();
      img.src = url;
      this.images.set(url, img);
    }
  }

  public get(url: string): HTMLImageElement | null {
    const img = this.images.get(url);
    if (img && img.complete && img.naturalWidth > 0) {
      return img;
    }
    return null;
  }
}
