/* Admin roles and what each one may do. This is the single place that defines access.
   Rule: anything not listed here is denied. */

export const ROLES = ['owner', 'admin', 'order_manager', 'product_manager'];

export const ROLE_LABELS = {
  owner: 'Owner',
  admin: 'Admin',
  order_manager: 'Order Manager',
  product_manager: 'Product Manager'
};

export const PERMISSIONS = {
  owner: [
    'products.read', 'products.write',
    'categories.read', 'categories.manage',
    'uploads.write',
    'orders.read', 'orders.write',
    'customers.read', 'stats.read',
    'discounts.read', 'discounts.manage',
    'settings.manage',
    'admins.manage'
  ],
  admin: [
    'products.read', 'products.write',
    'categories.read', 'categories.manage',
    'uploads.write',
    'orders.read', 'orders.write',
    'customers.read', 'stats.read',
    'discounts.read', 'discounts.manage',
    'settings.manage'
  ],
  order_manager: [
    'orders.read', 'orders.write',
    'products.read'            // read-only: needed to build walk-in order carts
  ],
  product_manager: [
    'products.read', 'products.write',
    'categories.read', 'categories.manage',
    'uploads.write'
  ]
};

export const isRole = r => typeof r === 'string' && ROLES.includes(r);

export const permissionsFor = role =>
  (isRole(role) ? PERMISSIONS[role] : []).slice();

// Unknown role or unknown permission => false.
export const can = (role, permission) =>
  isRole(role) && PERMISSIONS[role].includes(permission);
