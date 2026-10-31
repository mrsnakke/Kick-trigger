// Canon versionado de los personajes. No vive en SQLite: la apariencia es fija,
// el lore dinámico del stream se guarda aparte en `lore_entries`.
const characters = require('./characters.json');

const CHARACTER_KEYS = ['grim', 'snak'];

function getCharacter(key) {
  return characters[String(key || '').toLowerCase()] || null;
}

function getOutfits(characterKey) {
  const character = getCharacter(characterKey);
  return character && character.outfits ? character.outfits : {};
}

function getDefaultOutfit(characterKey) {
  const outfits = getOutfits(characterKey);
  for (const [key, outfit] of Object.entries(outfits)) {
    if (outfit.default) return key;
  }
  return Object.keys(outfits)[0] || null;
}

function isValidOutfit(characterKey, outfitKey) {
  return !!getOutfits(characterKey)[outfitKey];
}

function getOutfit(characterKey, outfitKey) {
  const outfits = getOutfits(characterKey);
  return outfits[outfitKey] || outfits[getDefaultOutfit(characterKey)] || null;
}

function getOutfitLabel(characterKey, outfitKey) {
  const outfit = getOutfit(characterKey, outfitKey);
  return outfit ? outfit.label : '';
}

function getOutfitDetail(characterKey, outfitKey) {
  const outfit = getOutfit(characterKey, outfitKey);
  if (!outfit) return '';
  return outfit.details ? outfit.label + ': ' + outfit.details : outfit.label + ': ' + outfit.summary;
}

function getOutfitSummary(characterKey, outfitKey) {
  const outfit = getOutfit(characterKey, outfitKey);
  if (!outfit) return '';
  return outfit.label + ' — ' + outfit.summary;
}

function listOutfits(characterKey) {
  return Object.entries(getOutfits(characterKey)).map(([key, outfit]) => ({
    key,
    label: outfit.label,
    default: !!outfit.default,
  }));
}

function getGrimAppearance(outfitKey) {
  return getOutfitSummary('grim', outfitKey);
}

function getSnakAppearance(outfitKey) {
  return getOutfitSummary('snak', outfitKey);
}

module.exports = {
  characters,
  CHARACTER_KEYS,
  getCharacter,
  getOutfits,
  getDefaultOutfit,
  isValidOutfit,
  getOutfit,
  getOutfitLabel,
  getOutfitDetail,
  getOutfitSummary,
  listOutfits,
  getGrimAppearance,
  getSnakAppearance,
};
