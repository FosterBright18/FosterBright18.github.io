// Media slots: which files can fill one, and whether this is a local preview (which shows file names on empty slots).
export const LOCAL = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/.test(location.hostname);
export const sources = item => /\.\w+$/.test(item.src) ? [item.src] : [item.src + '.jpg', item.src + '.png'];
