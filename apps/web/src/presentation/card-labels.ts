// The display name of a saved card's brand (DEV-001): shown beside the last
// four digits wherever a saved card is named.

const BRANDS: Readonly<Record<string, string>> = Object.freeze({
  visa: "Visa",
  mastercard: "Mastercard",
  amex: "American Express",
  discover: "Discover",
  diners: "Diners Club",
  jcb: "JCB",
  unionpay: "UnionPay",
});

export function cardBrandLabel(brand: string): string {
  return (
    BRANDS[brand] ??
    brand.charAt(0).toUpperCase() + brand.slice(1).replaceAll("_", " ")
  );
}
