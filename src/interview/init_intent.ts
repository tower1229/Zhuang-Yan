export interface ExplicitInitIntent {
  mode: "init" | "rebuild";
  language: "zh" | "en";
  cityPool?: string;
  requestedCityRaw?: string;
}

function stripZhCityParticles(raw: string): string {
  let cleaned = raw.trim();
  let prev = "";
  while (cleaned !== prev) {
    prev = cleaned;
    cleaned = cleaned
      .replace(/(?:好了|就行|即可)$/u, "")
      .replace(/[吧呢啊呀嘛啦哦了]+$/u, "")
      .trim();
  }
  return cleaned;
}

function parseGeographicIntent(text: string): Pick<ExplicitInitIntent, "cityPool" | "requestedCityRaw"> {
  const regionMatch = text.match(/--region\s+([A-Za-z]{2})\b/i);
  const cityFlagMatch = text.match(/--city\s+([^\n]+?)(?=\s+--|$)/i);
  const zhCityMatch = text.match(/(?:城市选|常住地选)\s*([^\s，。！？,.;!?]+)/);
  const flagCity = cityFlagMatch?.[1]?.trim() ?? "";
  const zhCity = zhCityMatch?.[1] ? stripZhCityParticles(zhCityMatch[1]) : "";
  if (flagCity && zhCity && flagCity !== zhCity) {
    return {};
  }
  const cityValue = flagCity || zhCity;
  const globalMatch = /--global\b|全球随机|全球城市|\bglobal\s+city\b/i.test(text);

  const selectorCount = Number(Boolean(regionMatch)) + Number(Boolean(cityValue)) + Number(globalMatch);
  if (selectorCount !== 1) {
    return {};
  }
  if (regionMatch) {
    return { cityPool: regionMatch[1].toUpperCase() };
  }
  if (cityValue) {
    return { requestedCityRaw: cityValue };
  }
  return { cityPool: "global" };
}

export function detectExplicitInitIntent(userMessage: string): ExplicitInitIntent | null {
  const text = userMessage.trim();
  if (!text) return null;
  const geo = parseGeographicIntent(text);
  if (/^(?:rebuild persona|regenerate persona settings)/i.test(text)) {
    return { mode: "rebuild", language: "en", ...geo };
  }
  if (/^(?:重建人格|重新生成人格|重置人格)/.test(text)) {
    return { mode: "rebuild", language: "zh", ...geo };
  }
  if (/^(?:initialize persona|run persona initialization)/i.test(text)) {
    return { mode: "init", language: "en", ...geo };
  }
  if (/^(?:调用\s*persona\s*进行初始化|初始化人格|\/persona\s+init)/i.test(text)) {
    return {
      mode: /--rebuild\b/i.test(text) ? "rebuild" : "init",
      language: /--en\b/i.test(text) ? "en" : "zh",
      ...geo,
    };
  }
  return null;
}
