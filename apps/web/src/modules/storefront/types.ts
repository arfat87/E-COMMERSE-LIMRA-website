import type { DeliveryPricingConfig, WebsiteMediaConfig } from '@limra/shared';
import type { OrderRecord } from '../../core/module-types.js';
import type { CatalogItem } from './catalog.js';

export interface ActiveDeliveryLocation {
  label: string;
  delivery_address: string;
  landmark: string;
  delivery_notes: string;
  areaName: string;
  latitude: number | null;
  longitude: number | null;
  distanceKm: number | null;
  locationVerified: boolean;
}

export interface DeliveryAreaRecord {
  id: string | number;
  name: string;
  delivery_fee?: number | null;
  min_order?: number | null;
  estimated_time?: string | null;
}

export interface PublicMapsConfig {
  googleMapsEnabled: boolean;
  googleMapsApiKey: string;
  upiId: string;
  merchantName: string;
  razorpayEnabled: boolean;
  restaurantCoords: { lat: number; lng: number };
  deliveryAreas: DeliveryAreaRecord[];
  deliveryPricing: DeliveryPricingConfig;
  websiteMedia: WebsiteMediaConfig;
}

export interface SavedAddressRecord {
  id: string;
  label: 'Home' | 'Work' | 'Other';
  address_line: string;
  address?: string;
  landmark: string;
  delivery_area: string;
  delivery_notes: string;
  latitude: number | null;
  longitude: number | null;
  location_verified: boolean;
  is_default: boolean;
}

export interface CustomerPrivacyPrefs {
  save_addresses: boolean;
  order_updates: boolean;
  promo_offers: boolean;
  share_live_location: boolean;
}

export interface CustomerProfileRecord {
  id?: string;
  auth_user_id?: string;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  addresses?: SavedAddressRecord[];
  default_address_id?: string | null;
  privacy_prefs?: CustomerPrivacyPrefs;
  favorite_items?: Array<string | number>;
}

export interface CartLineItem {
  item: CatalogItem;
  qty: number;
}

export interface TrackedOrderInfo extends OrderRecord {
  customer_phone?: string | null;
  accepted_at?: string | null;
  rider_latitude?: number | null;
  rider_longitude?: number | null;
}
