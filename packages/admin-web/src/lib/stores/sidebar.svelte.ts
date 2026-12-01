import { MediaQuery } from 'svelte/reactivity';

const wide = new MediaQuery('min-width: 48rem');

class SidebarStore {
  isOpen = $derived(wide.current);

  reset() {
    this.isOpen = wide.current;
  }

  toggle() {
    this.isOpen = wide.current ? true : !this.isOpen;
  }
}

export const sidebarStore = new SidebarStore();
