// Order form language (Bright, 25 Dec 2026): DR Congo and Ivory Coast landing
// pages are in French, so the public order form can be too. Set per product
// (Order Form Builder) or with lang=fr on the embed link (the link wins).
// Only customer-facing text. Package names come from package data and stay
// as typed; admin screens and order records stay English.
//
// Keyed by the English text, so English needs no entry and an untranslated
// string simply shows in English. {name} placeholders are filled from vars.

export type FormLang = "en" | "fr";

const FR: Record<string, string> = {
  "{name}, {qty} {unit}, {price}. Choose and go to the order form.": "{name}, {qty} {unit}, {price}. Choisir et aller au formulaire.",
  "{price} each": "{price} l'unité",
  "+{n} free gift": "+{n} cadeau gratuit",
  "+{n} free gifts": "+{n} cadeaux gratuits",
  "Choose {name}": "Choisir {name}",
  "pc": "pièce",
  "pcs": "pièces",
  "Added to {count} orders": "Ajouté à {count} commandes",
  "Last added {when}": "Dernier ajout {when}",
  "Popular additional item": "Article populaire",
  "Buyers often add this before they submit their order": "Les clients l'ajoutent souvent avant d'envoyer leur commande",
  "Most buyers add this": "La plupart des clients l'ajoutent",
  "just now": "à l'instant",
  "{n} min ago": "il y a {n} min",
  "{n} mins ago": "il y a {n} min",
  "{n} hour ago": "il y a {n} heure",
  "{n} hours ago": "il y a {n} heures",
  "{n} day ago": "il y a {n} jour",
  "{n} days ago": "il y a {n} jours",
  "Combo add-on": "Combo en plus",
  "Additional item": "Article en plus",
  "This order form is still being prepared. Please retry in a moment.": "Ce formulaire est en cours de préparation. Réessayez dans un instant.",
  "We’re reconnecting to the order form. Please wait a moment and retry.": "Reconnexion au formulaire en cours. Patientez un instant puis réessayez.",
  "Could not load the order form.": "Impossible de charger le formulaire.",
  "We saved your request. The form refreshed, and our team will confirm the latest package with you shortly.": "Votre demande est enregistrée. Le formulaire a été actualisé et notre équipe vous confirmera le pack très vite.",
  "We saved your request while the order system was temporarily offline. Our team will contact you shortly.": "Votre demande est enregistrée pendant une coupure du système. Notre équipe vous contactera très vite.",
  "Could not add this offer. Please try again.": "Impossible d'ajouter cette offre. Veuillez réessayer.",
  "Contact": "Contact",
  "Name, phone, WhatsApp": "Nom, téléphone, WhatsApp",
  "Delivery": "Livraison",
  "Address, state, timing": "Adresse, région, moment",
  "Review & place": "Vérifier et commander",
  "Check total, then place": "Vérifiez le total, puis commandez",
  "Complete the steps above and we’ll guide you to the final order button.": "Complétez les étapes ci-dessus et nous vous guiderons jusqu'au bouton final.",
  "Ready to submit": "Prêt à envoyer",
  "Almost there": "Presque terminé",
  "{items} is saved. Tap the button below. If anything is missing, we will take you straight there.": "{items} est enregistré. Touchez le bouton ci-dessous. S'il manque quelque chose, nous vous y emmènerons.",
  "The extra item": "L'article en plus",
  "This is optional. If you add it now, we will include it with the order we already received.": "C'est facultatif. Si vous l'ajoutez maintenant, nous l'inclurons à la commande déjà reçue.",
  "Adding...": "Ajout en cours...",
  "Yes, add this too": "Oui, ajoutez-le aussi",
  "No thanks, show my order confirmation": "Non merci, voir ma confirmation",
  "We saved your request in this browser and will keep retrying automatically while the order system is offline. Please keep this tab open if possible.": "Votre demande est enregistrée dans ce navigateur et sera renvoyée automatiquement pendant la coupure. Gardez cet onglet ouvert si possible.",
  "We saved your request while the order system was temporarily offline. Our team will contact you shortly to confirm the details and arrange delivery.": "Votre demande est enregistrée pendant une coupure du système. Notre équipe vous contactera très vite pour confirmer les détails et organiser la livraison.",
  "Areas in {place} - tap yours": "Quartiers à {place} - touchez le vôtre",
  "Popular areas in {place} - tap yours or type it": "Quartiers populaires à {place} - touchez le vôtre ou tapez-le",
  "Pick your {region} first": "Choisissez d'abord votre {region}",
  "Checking package availability in {place}...": "Vérification des packs disponibles à {place}...",
  "No package is available in {place} right now": "Aucun pack n'est disponible à {place} pour le moment",
  "Some combo packages only show after we know where delivery will happen.": "Certains combos n'apparaissent qu'une fois le lieu de livraison connu.",
  "Please choose another state or contact us so we can help you pick the right option.": "Choisissez une autre région ou contactez-nous pour trouver la bonne option.",
  "Show previous {name} photo": "Photo précédente de {name}",
  "Show next {name} photo": "Photo suivante de {name}",
  "These discounted additional items only apply when you add them with the main offer. They are not available as stand-alone purchases at this discounted price.": "Ces articles à prix réduit ne sont valables qu'avec l'offre principale. Ils ne sont pas vendus seuls à ce prix.",
  "Already added": "Déjà ajouté",
  "Tap to close preview": "Touchez pour fermer l'aperçu",
  "Add from {price}": "Ajouter dès {price}",
  "Close preview": "Fermer l'aperçu",
  "Choose your bundle": "Choisissez votre lot",
  "Add this now": "Ajouter maintenant",
  "Quick extra additional item that fits this order.": "Un petit article en plus qui va avec cette commande.",
  "If you skip this, it'll cost you {full} later. This {offer} price disappears the moment you submit.": "Sans cet ajout maintenant, il vous coûtera {full} plus tard. Ce prix de {offer} disparaît dès l'envoi.",
  "Special price only when added with the main offer": "Prix spécial uniquement avec l'offre principale",
  "Add this too": "Ajoutez-le aussi",
  "If you skip this and come back later, it'll cost you {full}. This {offer} price disappears the moment you submit your order.": "Si vous revenez plus tard, il vous coûtera {full}. Ce prix de {offer} disparaît dès l'envoi de votre commande.",
  "These discounted additional items only apply when you add them with the main offer.": "Ces articles à prix réduit ne sont valables qu'avec l'offre principale.",
  "Easy extra additional item that fits this order.": "Un article en plus facile qui va avec cette commande.",
  "Free gift": "Cadeau gratuit",
  // Fields
  "Your Name *": "Votre nom *",
  "Phone Number *": "Numéro de téléphone *",
  "Phone Number * (e.g. {example})": "Numéro de téléphone * (ex. {example})",
  "WhatsApp No.": "Numéro WhatsApp",
  "WhatsApp No. *": "Numéro WhatsApp *",
  "Use phone number for WhatsApp": "Utiliser le numéro de téléphone pour WhatsApp",
  "Your Email * (for your order receipt)": "Votre e-mail * (pour votre reçu)",
  "Your Email (for your order receipt)": "Votre e-mail (pour votre reçu)",
  "Select your {region} *": "Choisissez votre {region} *",
  "Your City / Area": "Votre ville / quartier",
  "Your City / Area *": "Votre ville / quartier *",
  "House No. & Street": "Adresse (rue, numéro, repère)",
  "House No. & Street *": "Adresse (rue, numéro, repère) *",
  "More areas": "Plus de quartiers",
  "SELECT YOUR PACKAGE *": "CHOISISSEZ VOTRE PACK *",
  "When would you like it delivered? *": "Quand souhaitez-vous être livré ? *",
  "Select a delivery time *": "Choisissez un moment de livraison *",
  "Today": "Aujourd'hui",
  "Tomorrow": "Demain",
  "Day After": "Après-demain",
  "💳 Pay On Delivery": "💳 Paiement à la livraison",
  "Order Now": "Commander maintenant",
  "Place My Order": "Valider ma commande",
  "Submitting...": "Envoi en cours...",
  "Free delivery · Pay on delivery · Inspect before you pay": "Livraison gratuite · Paiement à la livraison · Vérifiez avant de payer",
  "Best value": "Meilleure offre",
  "Your Order Summary": "Récapitulatif de votre commande",

  // Errors
  "Customer name is required.": "Votre nom est obligatoire.",
  "Phone number is required.": "Le numéro de téléphone est obligatoire.",
  "WhatsApp number is required.": "Le numéro WhatsApp est obligatoire.",
  "Email is required: we send your order receipt there.": "L'e-mail est obligatoire : nous y envoyons votre reçu.",
  "Please check your email, e.g. name@gmail.com.": "Vérifiez votre e-mail, ex. nom@gmail.com.",
  "Delivery address is required.": "L'adresse de livraison est obligatoire.",
  "City is required.": "La ville est obligatoire.",
  "Please select your {region}.": "Veuillez choisir votre {region}.",
  "Please select a delivery time.": "Veuillez choisir un moment de livraison.",
  "Please confirm before submitting.": "Veuillez confirmer avant d'envoyer.",
  "Please acknowledge the commitment fee notice.": "Veuillez accepter l'avis sur les frais d'engagement.",
  "Please complete the highlighted fields:": "Veuillez compléter les champs en surbrillance :",
  "Once the missing fields are completed, we’ll submit the order automatically after about 12 seconds if nothing else happens.": "Une fois les champs manquants remplis, nous enverrons la commande automatiquement après environ 12 secondes.",
  "This looks like an email. Please type where we should deliver: your street, area or a nearby landmark.": "Ceci ressemble à un e-mail. Indiquez où vous livrer : votre rue, quartier ou un repère proche.",
  "Please add a little more so we can find you: your house number and street, or a nearby landmark, e.g. {example}.": "Ajoutez un peu plus de détails pour qu'on vous trouve : numéro et rue, ou un repère proche, ex. {example}.",
  "You already gave us your {region} and city. Please add your house number, street and a nearby landmark so we can find you, e.g. {example}.": "Vous avez déjà indiqué votre {region} et votre ville. Ajoutez votre numéro, votre rue et un repère proche pour qu'on vous trouve, ex. {example}.",
  "This number is too short. {people} numbers have {digits} digits, like {example}.": "Ce numéro est trop court. Les numéros {people} ont {digits} chiffres, comme {example}.",
  "This number is too long. {people} numbers have {digits} digits, like {example}.": "Ce numéro est trop long. Les numéros {people} ont {digits} chiffres, comme {example}.",
  "Please check this number. It should look like {example}.": "Vérifiez ce numéro. Il doit ressembler à {example}.",
  "Could not submit your order. Please try again.": "Impossible d'envoyer votre commande. Veuillez réessayer.",
  "All required fields complete - submitting your order now...": "Tous les champs sont remplis - envoi de votre commande...",

  // States, steps and the thank-you screen
  "Loading order form...": "Chargement du formulaire...",
  "Fetching the latest product and package details for this embed link.": "Chargement des derniers détails du produit et des packs.",
  "Order form unavailable": "Formulaire indisponible",
  "Retry": "Réessayer",
  "Back": "Retour",
  "Order breakdown so far": "Détail de votre commande",
  "Each additional item appears here as soon as you add it.": "Chaque article ajouté apparaît ici.",
  "Main offer": "Offre principale",
  "Main package": "Pack principal",
  "Remove add-on": "Retirer l'article",
  "Remove add-on from order": "Retirer l'article de la commande",
  "Remove {name} from order": "Retirer {name} de la commande",
  "Total so far": "Total pour l'instant",
  "Total": "Total",
  "FREE": "GRATUIT",
  "Contact:": "Contact :",
  "Delivery:": "Livraison :",
  "Total to place now": "Total à commander",
  "Step 3 of 3 · Review and place your order": "Étape 3 sur 3 · Vérifiez et passez votre commande",
  "Your order is ready. Tap Place My Order to confirm it now.": "Votre commande est prête. Touchez Valider ma commande pour la confirmer.",
  "Review the details below, then tap Place My Order to finish.": "Vérifiez les détails ci-dessous, puis touchez Valider ma commande.",
  "Guided checkout": "Commande guidée",
  "Finish the 3 steps, then place your order": "Terminez les 3 étapes, puis passez votre commande",
  "Final action": "Dernière étape",
  "Tap Place My Order once you’re happy with the review above.": "Touchez Valider ma commande quand tout vous convient.",
  "Your order is ready. Place it now to lock in this offer.": "Votre commande est prête. Validez-la maintenant pour garder cette offre.",
  "Extra item added": "Article ajouté",
  "Next step: finish the order": "Prochaine étape : terminer la commande",
  "Continue to finish order": "Continuer pour terminer la commande",
  "Place order now - {total}": "Commander maintenant - {total}",
  "Not sure about the extra item? You can remove it above and still complete the main order.": "Pas sûr de l'article ajouté ? Vous pouvez le retirer ci-dessus et terminer la commande principale.",
  "You can still place your order for normal delivery.": "Vous pouvez toujours commander avec la livraison normale.",
  "Order received · optional add-on": "Commande reçue · article en option",
  "Your main order is already saved": "Votre commande principale est déjà enregistrée",
  "Optional add-on": "Article en option",
  "Thank you": "Merci",
  "Your order has been received and is being processed. Our team will contact you shortly to confirm the details and arrange delivery.": "Votre commande a bien été reçue. Notre équipe vous contactera très vite pour confirmer les détails et organiser la livraison.",
  "Redirecting…": "Redirection…",
  "Place another order": "Passer une autre commande",
  "Selected combo": "Combo choisi",
  "FEATURED COMBO": "COMBO VEDETTE",
  "STATE STOCK CHECKED": "STOCK VÉRIFIÉ",
  "Free gift included:": "Cadeau offert :",
  "Previous": "Précédent",
  "Next": "Suivant",
  "Tap thumbnails or use Next": "Touchez les vignettes ou Suivant",
  "Before you submit, add these discounted extras to your order": "Avant d'envoyer, ajoutez ces articles à prix réduit",
  "Tap any item below to preview the demo, see the bundle choices, and add it to your order.": "Touchez un article pour voir la démo, les choix de lot et l'ajouter à votre commande.",
  "Added": "Ajouté",
  "Add Extra Item to your order": "Ajouter un article à votre commande",
  "Choose the bundle you want below": "Choisissez votre lot ci-dessous",
  "Choose bundle": "Choisir le lot",
  "Quick add-on preview": "Aperçu rapide",
  "Dismiss message": "Fermer le message",
  "Your name": "Votre nom",
  "phone number": "numéro de téléphone",
  "Finish {count} missing detail": "Complétez {count} détail manquant",
  "Finish {count} missing details": "Complétez {count} détails manquants",
  "Your full delivery address, with a nearby landmark. E.g. {example}.": "Votre adresse complète, avec un repère proche. Ex. {example}.",
  "{count} unit": "{count} unité",
  "{count} units": "{count} unités",
  "{units} FREE": "{units} GRATUIT",
  "{units} for {price}": "{units} pour {price}",
  "1 slot left": "1 place restante",
  "{count} slots left": "{count} places restantes",
  "Last free-delivery slot left": "Dernière place en livraison gratuite",
  "Only {count} free-delivery slots left": "Plus que {count} places en livraison gratuite",
  "Free-delivery slots are moving fast": "Les places en livraison gratuite partent vite",
  "Today’s free-delivery slots are full.": "Les places en livraison gratuite d'aujourd'hui sont prises.",
  "This free-delivery round is full.": "Cette série de livraisons gratuites est complète.",
  "{claimed} of {limit} claimed already. Finish the form now to hold your free-delivery spot before it disappears.": "{claimed} sur {limit} déjà prises. Terminez le formulaire pour garder votre place en livraison gratuite.",
  "Please complete the highlighted fields.": "Veuillez compléter les champs en surbrillance.",
  "Once completed, we’ll submit automatically after a few seconds.": "Une fois remplis, nous enverrons la commande automatiquement après quelques secondes.",
  "Order ID": "N° de commande",
  "Saved Ref": "Réf. enregistrée",
  "Backup Ref": "Réf. de secours",
  "Still completing details? We’ll keep guiding you until the final submit step.": "Encore des détails à remplir ? Nous vous guidons jusqu'à l'envoi."
};

const REGION_FR: Record<string, string> = { state: "État", province: "province", county: "comté", region: "région", district: "district" };
const PEOPLE_FR: Record<string, string> = {
  Zambian: "zambiens", Kenyan: "kényans", Ghanaian: "ghanéens", Tanzanian: "tanzaniens", Ivorian: "ivoiriens", Congolese: "congolais", Cameroonian: "camerounais"
};

let current: FormLang = "en";
/** The public form sets this once per render: one form per page. */
export function setFormLang(lang: FormLang) { current = lang; }
export function formLang(): FormLang { return current; }

export function cleanFormLang(value: unknown): FormLang | null {
  const v = String(value ?? "").trim().toLowerCase();
  return v === "fr" || v.startsWith("fr-") || v === "french" || v === "francais" || v === "français" ? "fr" : v === "en" ? "en" : null;
}

const fill = (text: string, vars?: Record<string, string | number>) =>
  vars ? text.replace(/\{(\w+)\}/g, (_, key) => (vars[key] !== undefined ? String(vars[key]) : `{${key}}`)) : text;

/** Customer-facing text in the form's language. */
export function t(en: string, vars?: Record<string, string | number>): string {
  const translated = current === "fr" ? FR[en] : undefined;
  return fill(translated ?? en, vars);
}

/** "state" / "province" / ... in the form's language. */
export function tRegion(word: string): string {
  return current === "fr" ? (REGION_FR[word] ?? word) : word;
}
export function tPeople(people: string): string {
  return current === "fr" ? (PEOPLE_FR[people] ?? people) : people;
}

/** "1 pc of X" / "2 pcs of X" / "FREE ..." in the form's language. Product unit words typed by the team stay as typed. */
export function tCount(label: string): string {
  if (current !== "fr") return label;
  return label
    .replace(/^FREE /, "GRATUIT ")
    .replace(/(^|GRATUIT )(\d+) (pcs?) of /, (_m, lead, qty, word) => `${lead}${qty} ${word === "pc" ? "pièce" : "pièces"} de `)
    .replace(/(^|GRATUIT )(\d+) (\S+) of /, "$1$2 $3 de ");
}

/** Every French entry, for the completeness check in tests. */
export const FRENCH_STRINGS = FR;
