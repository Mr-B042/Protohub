/**
 * The order form by country (Bright, 11 Nov 2026: Zambia branch). The form
 * learns the country from the product's branch; Nigeria stays exactly as it
 * was, Zambia gets +260 phones, its 10 provinces and main towns.
 */
import { nigerianPhoneProblem } from "./ng-phone";
import { formLang, t, tPeople } from "./order-form-i18n";

export type FormCountry = "NG" | "ZM" | "KE" | "GH" | "TZ" | "CI" | "CD" | "CM";
const FORM_COUNTRIES: readonly FormCountry[] = ["NG", "ZM", "KE", "GH", "TZ", "CI", "CD", "CM"];
export const formCountryOf = (code: string | null | undefined): FormCountry => {
  const c = String(code ?? "").toUpperCase() as FormCountry;
  return FORM_COUNTRIES.includes(c) ? c : "NG";
};

export const DIAL_CODE: Record<FormCountry, string> = { NG: "+234", ZM: "+260", KE: "+254", GH: "+233", TZ: "+255", CI: "+225", CD: "+243", CM: "+237" };
export const META_COUNTRY: Record<FormCountry, string> = { NG: "ng", ZM: "zm", KE: "ke", GH: "gh", TZ: "tz", CI: "ci", CD: "cd", CM: "cm" };

// ── Zambia ──────────────────────────────────────────────────────────

export const ZAMBIA_PROVINCES = [
  "Lusaka", "Copperbelt", "Central", "Southern", "Eastern", "Northern", "Luapula", "Muchinga", "North-Western", "Western"
] as const;

/** Main towns and Lusaka/Copperbelt areas, for the area hints. Customers can still type any place. */
export const ZAMBIA_TOWNS: Record<string, string[]> = {
  Lusaka: ["Lusaka CBD", "Kabulonga", "Woodlands", "Roma", "Chelston", "Kalingalinga", "Matero", "Chilenje", "Emmasdale", "Kabwata", "Libala", "Chawama", "Mtendere", "Kafue", "Chongwe", "Chilanga"],
  Copperbelt: ["Ndola", "Kitwe", "Chingola", "Mufulira", "Luanshya", "Chililabombwe", "Kalulushi"],
  Central: ["Kabwe", "Kapiri Mposhi", "Mkushi", "Serenje", "Mumbwa"],
  Southern: ["Livingstone", "Choma", "Mazabuka", "Monze", "Kalomo", "Siavonga"],
  Eastern: ["Chipata", "Petauke", "Katete", "Lundazi"],
  Northern: ["Kasama", "Mbala", "Mpulungu", "Luwingu"],
  Luapula: ["Mansa", "Kawambwa", "Samfya", "Nchelenge"],
  Muchinga: ["Chinsali", "Mpika", "Nakonde", "Isoka"],
  "North-Western": ["Solwezi", "Kasempa", "Mwinilunga", "Zambezi"],
  Western: ["Mongu", "Kaoma", "Senanga", "Sesheke"]
};
export const ZAMBIA_KNOWN_AREAS: readonly string[] = Object.values(ZAMBIA_TOWNS).flat();

const fold = (value: string) => value.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "");
export function zambiaAreaSuggestions(province: string, typed: string, limit = 8): string[] {
  const towns = ZAMBIA_TOWNS[province] ?? [];
  const query = fold(typed);
  if (!query) return towns.slice(0, limit);
  if (towns.some((town) => fold(town) === query)) return [];
  return towns.filter((town) => fold(town).includes(query)).slice(0, limit);
}
export const zambiaAddressExample = (province: string) =>
  province === "Copperbelt" ? "Plot 12, Broadway, near Ndola Central Hospital" : "Plot 12, Great East Road, near Arcades Mall";

const ZM_PHONE_EXAMPLE = "0971234567";
/** The 9-digit Zambian number without +260 or the leading 0. */
export function zambianPhoneCore(value: string | null | undefined) {
  let digits = String(value ?? "").replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("260") && digits.length > 9) digits = digits.slice(3);
  if (digits.startsWith("0")) digits = digits.slice(1);
  return digits;
}
/** What is wrong with a Zambian number, in the customer's words; null when it is fine. */
export function zambianPhoneProblem(value: string): string | null {
  const core = zambianPhoneCore(value);
  if (!core) return null;
  if (core.length < 9) return `This number is too short. Zambian numbers have 10 digits, like ${ZM_PHONE_EXAMPLE}.`;
  if (core.length > 9) return `This number is too long. Zambian numbers have 10 digits, like ${ZM_PHONE_EXAMPLE}.`;
  if (!/^[79]/.test(core)) return `Please check this number. It should look like ${ZM_PHONE_EXAMPLE}.`;
  return null;
}

// ── Six more countries (Bright, 20 Dec 2026: Edge Brusher Max) ──────────

type CountryForm = {
  /** "Kenyan numbers have 10 digits". */
  people: string;
  /** What the form calls a region: county, region, district, province. */
  regionWord: string;
  /** National number without the trunk 0, and whether people write a 0 first. */
  digits: number; trunkZero: boolean; mobile: RegExp; phoneExample: string;
  regions: readonly string[];
  towns: Record<string, string[]>;
  address: (region: string) => string;
};

const OTHER: Record<Exclude<FormCountry, "NG">, CountryForm> = {
  ZM: {
    people: "Zambian", regionWord: "province", digits: 9, trunkZero: true, mobile: /^[79]/, phoneExample: ZM_PHONE_EXAMPLE,
    regions: ZAMBIA_PROVINCES, towns: ZAMBIA_TOWNS, address: zambiaAddressExample
  },
  KE: {
    people: "Kenyan", regionWord: "county", digits: 9, trunkZero: true, mobile: /^[17]/, phoneExample: "0712345678",
    regions: [
      "Nairobi", "Mombasa", "Kiambu", "Nakuru", "Kisumu", "Machakos", "Kajiado", "Uasin Gishu", "Kilifi", "Kakamega", "Nyeri", "Meru",
      "Kwale", "Tana River", "Lamu", "Taita-Taveta", "Garissa", "Wajir", "Mandera", "Marsabit", "Isiolo", "Tharaka-Nithi", "Embu", "Kitui",
      "Makueni", "Nyandarua", "Kirinyaga", "Murang'a", "Turkana", "West Pokot", "Samburu", "Trans-Nzoia", "Elgeyo-Marakwet", "Nandi",
      "Baringo", "Laikipia", "Narok", "Kericho", "Bomet", "Vihiga", "Bungoma", "Busia", "Siaya", "Homa Bay", "Migori", "Kisii", "Nyamira"
    ],
    towns: {
      Nairobi: ["Nairobi CBD", "Westlands", "Kilimani", "Kileleshwa", "Lavington", "Karen", "Langata", "South B", "South C", "Embakasi", "Kasarani", "Roysambu", "Eastleigh", "Parklands", "Donholm", "Kahawa"],
      Mombasa: ["Mombasa CBD", "Nyali", "Bamburi", "Kisauni", "Likoni", "Tudor", "Changamwe"],
      Kiambu: ["Thika", "Ruiru", "Juja", "Kiambu Town", "Kikuyu", "Ruaka", "Limuru"],
      Nakuru: ["Nakuru Town", "Naivasha", "Gilgil", "Molo"],
      Kisumu: ["Kisumu CBD", "Milimani", "Kondele", "Mamboleo"],
      Machakos: ["Machakos Town", "Athi River", "Syokimau", "Mlolongo"],
      Kajiado: ["Kitengela", "Ongata Rongai", "Ngong", "Kajiado Town"],
      "Uasin Gishu": ["Eldoret"], Kilifi: ["Kilifi Town", "Malindi", "Mtwapa", "Watamu"], Kakamega: ["Kakamega Town", "Mumias"],
      Nyeri: ["Nyeri Town", "Karatina"], Meru: ["Meru Town", "Maua"]
    },
    address: () => "House 12, Ngong Road, near Prestige Plaza"
  },
  GH: {
    people: "Ghanaian", regionWord: "region", digits: 9, trunkZero: true, mobile: /^[235]/, phoneExample: "0241234567",
    regions: [
      "Greater Accra", "Ashanti", "Western", "Central", "Eastern", "Volta", "Northern", "Bono", "Bono East", "Ahafo",
      "Western North", "Oti", "Savannah", "North East", "Upper East", "Upper West"
    ],
    towns: {
      "Greater Accra": ["Accra Central", "East Legon", "Osu", "Madina", "Adenta", "Spintex", "Tema", "Dansoman", "Lapaz", "Achimota", "Teshie", "Nungua", "Dome", "Kaneshie", "Haatso"],
      Ashanti: ["Kumasi", "Obuasi", "Ejisu", "Konongo", "Mampong"], Western: ["Takoradi", "Sekondi", "Tarkwa"], Central: ["Cape Coast", "Kasoa", "Winneba"],
      Eastern: ["Koforidua", "Nkawkaw", "Nsawam"], Volta: ["Ho", "Hohoe", "Keta"], Northern: ["Tamale", "Yendi"], Bono: ["Sunyani", "Berekum"],
      "Bono East": ["Techiman", "Kintampo"], "Upper East": ["Bolgatanga", "Navrongo", "Bawku"], "Upper West": ["Wa", "Tumu", "Lawra"]
    },
    address: () => "House 12, Spintex Road, near Palace Mall"
  },
  TZ: {
    people: "Tanzanian", regionWord: "region", digits: 9, trunkZero: true, mobile: /^[67]/, phoneExample: "0712345678",
    regions: [
      "Dar es Salaam", "Arusha", "Dodoma", "Mwanza", "Mbeya", "Morogoro", "Kilimanjaro", "Tanga", "Pwani", "Mjini Magharibi",
      "Geita", "Iringa", "Kagera", "Katavi", "Kigoma", "Lindi", "Manyara", "Mara", "Mtwara", "Njombe", "Rukwa", "Ruvuma",
      "Shinyanga", "Simiyu", "Singida", "Songwe", "Tabora", "Kaskazini Pemba", "Kusini Pemba", "Kaskazini Unguja", "Kusini Unguja"
    ],
    towns: {
      "Dar es Salaam": ["Kinondoni", "Ilala", "Temeke", "Ubungo", "Kigamboni", "Mikocheni", "Masaki", "Sinza", "Mbezi", "Kariakoo", "Kimara", "Tegeta", "Mwenge"],
      Arusha: ["Arusha City", "Usa River"], Dodoma: ["Dodoma City"], Mwanza: ["Mwanza City", "Ilemela"], Mbeya: ["Mbeya City", "Tukuyu", "Chunya"],
      Morogoro: ["Morogoro Town"], Kilimanjaro: ["Moshi"], Tanga: ["Tanga City"], Pwani: ["Kibaha", "Bagamoyo"], "Mjini Magharibi": ["Zanzibar Town", "Stone Town", "Mwanakwerekwe"]
    },
    address: () => "Plot 12, Bagamoyo Road, near Mlimani City"
  },
  CI: {
    people: "Ivorian", regionWord: "district", digits: 10, trunkZero: false, mobile: /^0[157]/, phoneExample: "0707123456",
    regions: [
      "Abidjan", "Yamoussoukro", "Vallée du Bandama", "Bas-Sassandra", "Sassandra-Marahoué", "Montagnes", "Lagunes", "Comoé",
      "Savanes", "Gôh-Djiboua", "Lacs", "Zanzan", "Woroba", "Denguélé"
    ],
    towns: {
      Abidjan: ["Cocody", "Yopougon", "Abobo", "Adjamé", "Plateau", "Marcory", "Treichville", "Koumassi", "Port-Bouët", "Attécoubé", "Bingerville", "Anyama", "Songon"],
      Yamoussoukro: ["Yamoussoukro"], "Vallée du Bandama": ["Bouaké", "Katiola"], "Bas-Sassandra": ["San-Pédro", "Soubré", "Sassandra"],
      "Sassandra-Marahoué": ["Daloa", "Bouaflé"], Montagnes: ["Man", "Danané", "Duékoué"], Lagunes: ["Dabou", "Agboville"],
      Comoé: ["Abengourou", "Grand-Bassam", "Aboisso"], Savanes: ["Korhogo", "Ferkessédougou"], "Gôh-Djiboua": ["Gagnoa", "Divo"],
      Lacs: ["Dimbokro", "Toumodi"], Zanzan: ["Bondoukou", "Bouna"], Woroba: ["Séguéla", "Touba"], "Denguélé": ["Odienné"]
    },
    address: () => "Cocody Riviera 2, near the Riviera 2 pharmacy"
  },
  CD: {
    people: "Congolese", regionWord: "province", digits: 9, trunkZero: true, mobile: /^[89]/, phoneExample: "0812345678",
    regions: [
      "Kinshasa", "Haut-Katanga", "Lualaba", "North Kivu", "South Kivu", "Kongo Central", "Tshopo", "Kasaï-Oriental", "Kasaï-Central",
      "Kasaï", "Ituri", "Équateur", "Kwilu", "Kwango", "Mai-Ndombe", "Lomami", "Sankuru", "Maniema", "Haut-Uélé", "Bas-Uélé",
      "Mongala", "Nord-Ubangi", "Sud-Ubangi", "Tshuapa", "Tanganyika", "Haut-Lomami"
    ],
    towns: {
      Kinshasa: ["Gombe", "Limete", "Ngaliema", "Kintambo", "Lemba", "Matete", "Masina", "Ndjili", "Kalamu", "Bandalungwa", "Kasa-Vubu", "Lingwala", "Barumbu", "Ngaba", "Mont-Ngafula", "Kimbanseke", "Selembao", "Makala"],
      "Haut-Katanga": ["Lubumbashi", "Likasi", "Kipushi"], Lualaba: ["Kolwezi"], "North Kivu": ["Goma", "Butembo", "Beni"], "South Kivu": ["Bukavu", "Uvira"],
      "Kongo Central": ["Matadi", "Boma", "Mbanza-Ngungu"], Tshopo: ["Kisangani"], "Kasaï-Oriental": ["Mbuji-Mayi"], "Kasaï-Central": ["Kananga"],
      Ituri: ["Bunia"], "Équateur": ["Mbandaka"], Kwilu: ["Kikwit", "Bandundu"], Tanganyika: ["Kalemie"]
    },
    address: () => "12 Avenue de la Justice, Gombe, near the Gombe roundabout"
  },
  CM: {
    people: "Cameroonian", regionWord: "region", digits: 9, trunkZero: false, mobile: /^[26]/, phoneExample: "677123456",
    regions: ["Littoral", "Centre", "West", "Northwest", "Southwest", "South", "East", "Adamawa", "North", "Far North"],
    towns: {
      Littoral: ["Douala Akwa", "Bonapriso", "Bonanjo", "Bonamoussadi", "Makepe", "Deido", "Ndokoti", "Logbaba", "PK14", "Nkongsamba"],
      Centre: ["Yaoundé Bastos", "Mvan", "Essos", "Biyem-Assi", "Mendong", "Nlongkak", "Odza", "Omnisport", "Mbalmayo", "Obala"],
      West: ["Bafoussam", "Dschang", "Mbouda"], Northwest: ["Bamenda", "Kumbo"], Southwest: ["Buea", "Limbe", "Kumba", "Tiko"],
      South: ["Ebolowa", "Kribi", "Sangmélima"], East: ["Bertoua", "Batouri"], Adamawa: ["Ngaoundéré", "Meiganga"], North: ["Garoua", "Guider"],
      "Far North": ["Maroua", "Kousséri", "Mokolo"]
    },
    address: () => "Rue 1.234, Bonapriso, near Carrefour Bonapriso"
  }
};

// Main towns for every other region (Bright, 20 Dec 2026: "add all the towns"),
// so each region in each country shows tap-to-pick areas.
const MORE_TOWNS: Partial<Record<Exclude<FormCountry, "NG" | "ZM">, Record<string, string[]>>> = {
  KE: {
    Kwale: ["Kwale Town", "Ukunda", "Diani", "Msambweni", "Lunga Lunga"], "Tana River": ["Hola", "Garsen", "Bura"],
    Lamu: ["Lamu Town", "Mpeketoni", "Witu"], "Taita-Taveta": ["Voi", "Wundanyi", "Taveta", "Mwatate"],
    Garissa: ["Garissa Town", "Dadaab", "Masalani"], Wajir: ["Wajir Town", "Habaswein"], Mandera: ["Mandera Town", "El Wak", "Rhamu"],
    Marsabit: ["Marsabit Town", "Moyale", "Laisamis"], Isiolo: ["Isiolo Town", "Merti"], "Tharaka-Nithi": ["Chuka", "Kathwana", "Marimanti"],
    Embu: ["Embu Town", "Runyenjes", "Siakago"], Kitui: ["Kitui Town", "Mwingi", "Mutomo"], Makueni: ["Wote", "Makindu", "Mtito Andei", "Emali"],
    Nyandarua: ["Ol Kalou", "Engineer", "Njabini"], Kirinyaga: ["Kerugoya", "Kutus", "Sagana", "Wang'uru"],
    "Murang'a": ["Murang'a Town", "Kangema", "Kenol", "Maragua"], Turkana: ["Lodwar", "Kakuma", "Lokichoggio"],
    "West Pokot": ["Kapenguria", "Makutano", "Chepareria"], Samburu: ["Maralal", "Baragoi", "Archers Post"],
    "Trans-Nzoia": ["Kitale", "Endebess", "Kiminini"], "Elgeyo-Marakwet": ["Iten", "Kapsowar", "Chepkorio"],
    Nandi: ["Kapsabet", "Nandi Hills", "Mosoriot"], Baringo: ["Kabarnet", "Eldama Ravine", "Marigat"],
    Laikipia: ["Nanyuki", "Nyahururu", "Rumuruti"], Narok: ["Narok Town", "Kilgoris", "Ololulunga"],
    Kericho: ["Kericho Town", "Litein", "Kipkelion"], Bomet: ["Bomet Town", "Sotik", "Longisa"], Vihiga: ["Mbale", "Luanda", "Majengo"],
    Bungoma: ["Bungoma Town", "Webuye", "Kimilili", "Chwele"], Busia: ["Busia Town", "Malaba", "Nambale", "Port Victoria"],
    Siaya: ["Siaya Town", "Bondo", "Ugunja", "Usenge"], "Homa Bay": ["Homa Bay Town", "Mbita", "Oyugis", "Kendu Bay"],
    Migori: ["Migori Town", "Rongo", "Awendo", "Isebania"], Kisii: ["Kisii Town", "Ogembo", "Suneka", "Marani"],
    Nyamira: ["Nyamira Town", "Keroka", "Nyansiongo"]
  },
  GH: {
    Ahafo: ["Goaso", "Bechem", "Kukuom", "Hwidiem"], "Western North": ["Sefwi Wiawso", "Bibiani", "Juaboso", "Enchi"],
    Oti: ["Dambai", "Nkwanta", "Jasikan", "Kadjebi"], Savannah: ["Damongo", "Bole", "Salaga", "Buipe"],
    "North East": ["Nalerigu", "Walewale", "Gambaga", "Chereponi"]
  },
  TZ: {
    Geita: ["Geita Town", "Katoro", "Chato"], Iringa: ["Iringa Town", "Mafinga"], Kagera: ["Bukoba", "Muleba", "Kayanga"],
    Katavi: ["Mpanda"], Kigoma: ["Kigoma-Ujiji", "Kasulu", "Kibondo"], Lindi: ["Lindi Town", "Nachingwea", "Kilwa Masoko"],
    Manyara: ["Babati", "Mbulu", "Katesh"], Mara: ["Musoma", "Tarime", "Bunda"], Mtwara: ["Mtwara Town", "Masasi", "Newala"],
    Njombe: ["Njombe Town", "Makambako"], Rukwa: ["Sumbawanga"], Ruvuma: ["Songea", "Mbinga", "Tunduru"],
    Shinyanga: ["Shinyanga Town", "Kahama"], Simiyu: ["Bariadi", "Maswa"], Singida: ["Singida Town", "Manyoni"],
    Songwe: ["Vwawa", "Tunduma", "Mlowo"], Tabora: ["Tabora Town", "Nzega", "Urambo", "Igunga"],
    "Kaskazini Pemba": ["Wete", "Konde"], "Kusini Pemba": ["Chake Chake", "Mkoani"],
    "Kaskazini Unguja": ["Mkokotoni", "Nungwi"], "Kusini Unguja": ["Koani", "Makunduchi", "Paje"]
  },
  CD: {
    "Kasaï": ["Tshikapa", "Ilebo"], Kwango: ["Kenge", "Kasongo-Lunda"], "Mai-Ndombe": ["Inongo", "Bolobo", "Nioki"],
    Lomami: ["Kabinda", "Mwene-Ditu"], Sankuru: ["Lusambo", "Lodja"], Maniema: ["Kindu", "Kasongo"],
    "Haut-Uélé": ["Isiro", "Watsa", "Durba"], "Bas-Uélé": ["Buta", "Aketi"], Mongala: ["Lisala", "Bumba"],
    "Nord-Ubangi": ["Gbadolite", "Mobayi-Mbongo"], "Sud-Ubangi": ["Gemena", "Zongo", "Libenge"], Tshuapa: ["Boende", "Ikela"],
    "Haut-Lomami": ["Kamina", "Kabongo", "Malemba-Nkulu"]
  }
};
for (const [country, extra] of Object.entries(MORE_TOWNS) as Array<[Exclude<FormCountry, "NG" | "ZM">, Record<string, string[]>]>) {
  OTHER[country].towns = { ...OTHER[country].towns, ...extra };
}

/** Regions shown in the form's picker for a non-Nigerian country. */
export const regionsFor = (country: FormCountry): string[] => (country === "NG" ? [] : [...OTHER[country].regions]);
export const townsFor = (country: FormCountry): Record<string, string[]> => (country === "NG" ? {} : OTHER[country].towns);
export const knownAreasFor = (country: FormCountry): readonly string[] => (country === "NG" ? [] : Object.values(OTHER[country].towns).flat());
/** "state" in Nigeria, "province" in Zambia, "county" in Kenya... */
export const regionWordFor = (country: FormCountry) => (country === "NG" ? "state" : OTHER[country].regionWord);
// French forms (lib/order-form-i18n.ts) get a French example for the French-speaking countries.
const ADDRESS_FR: Partial<Record<FormCountry, string>> = {
  CI: "Cocody Riviera 2, près de la pharmacie Riviera 2",
  CD: "12 Avenue de la Justice, Gombe, près du rond-point Gombe",
  CM: "Rue 1.234, Bonapriso, près du Carrefour Bonapriso"
};
export const addressExampleIn = (country: Exclude<FormCountry, "NG">, region: string) =>
  (formLang() === "fr" && ADDRESS_FR[country]) || OTHER[country].address(region);
export function areaSuggestionsIn(country: Exclude<FormCountry, "NG">, region: string, typed: string, limit = 8): string[] {
  const towns = OTHER[country].towns[region] ?? [];
  const query = fold(typed);
  if (!query) return towns.slice(0, limit);
  if (towns.some((town) => fold(town) === query)) return [];
  return towns.filter((town) => fold(town).includes(query)).slice(0, limit);
}

function nationalCore(country: Exclude<FormCountry, "NG">, value: string | null | undefined) {
  const c = OTHER[country];
  const dial = DIAL_CODE[country].slice(1);
  let digits = String(value ?? "").replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith(dial) && digits.length > c.digits) digits = digits.slice(dial.length);
  if (digits.length === c.digits + 1 && digits.startsWith("0")) digits = digits.slice(1);
  return digits;
}
function otherPhoneProblem(country: Exclude<FormCountry, "NG">, value: string): string | null {
  const c = OTHER[country];
  const core = nationalCore(country, value);
  if (!core) return null;
  const written = c.trunkZero ? c.digits + 1 : c.digits;
  // In the form's language (lib/order-form-i18n.ts; English unless the form is French).
  const vars = { people: tPeople(c.people), digits: written, example: c.phoneExample };
  if (core.length < c.digits) return t("This number is too short. {people} numbers have {digits} digits, like {example}.", vars);
  if (core.length > c.digits) return t("This number is too long. {people} numbers have {digits} digits, like {example}.", vars);
  if (!c.mobile.test(core)) return t("Please check this number. It should look like {example}.", vars);
  return null;
}

// ── Any country ─────────────────────────────────────────────────────

export const phoneProblemFor = (country: FormCountry, value: string) =>
  country === "NG" ? nigerianPhoneProblem(value) : country === "ZM" ? zambianPhoneProblem(value) : otherPhoneProblem(country, value);
export const phonePlaceholderFor = (country: FormCountry) => (country === "NG" ? null : OTHER[country].phoneExample);

/** Full international digits for Meta's matching (234…, 260…, 254…). */
export function metaPhoneDigits(country: FormCountry, value: string) {
  const digits = String(value ?? "").replace(/\D+/g, "");
  if (!digits) return "";
  if (country === "NG") {
    if (digits.startsWith("234")) return digits;
    if (digits.startsWith("0")) return `234${digits.slice(1)}`;
    return digits.length === 10 ? `234${digits}` : digits;
  }
  const core = nationalCore(country, value);
  return core.length === OTHER[country].digits ? `${DIAL_CODE[country].slice(1)}${core}` : digits;
}

/** The country a cart or order belongs to, from its money (DR Congo sells in US dollars). */
const COUNTRY_BY_CURRENCY: Record<string, FormCountry> = { NGN: "NG", ZMW: "ZM", KES: "KE", GHS: "GH", TZS: "TZ", XOF: "CI", XAF: "CM", USD: "CD" };
export const countryOfCurrency = (currency: string | null | undefined): FormCountry => COUNTRY_BY_CURRENCY[String(currency ?? "NGN").toUpperCase()] ?? "NG";
