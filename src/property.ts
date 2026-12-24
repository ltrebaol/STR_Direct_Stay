import generated from "./generated/property";

export interface Property {
  name: string; place: string; headline: string; intro: string; hero: string;
  facts: string[]; rules: string[];
  sections: { title: string; text: string; photo?: string }[];
  gallery: { photo: string; caption: string }[];
  license_label: string; license_required: boolean; tax_name: string; timezone: string;
  checkin: string; checkout: string;
  cancellation: { days: number; refund_percent: number }[];
  settings: Record<string, string>;
  agreement: string;
}
export const P: Property = generated;
