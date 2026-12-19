import { readFileSync } from 'fs';
import { join } from 'path';

let locale = 'zh-CN';
function loadMessages() {
  const file = join(__dirname, '..', 'renderer', 'locales', locale + '.json');
  return JSON.parse(readFileSync(file, 'utf8')).companion as Record<string, string>;
}
let messages = loadMessages();

export function setCompanionLocale(value: string) {
  if (value !== locale && (value === 'en-US' || value === 'zh-CN')) {
    locale = value;
    messages = loadMessages();
  }
}

export function companionText(key: string): string {
  return messages[key] ?? key;
}

export function isEnglish(): boolean {
  return locale === 'en-US';
}
