import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import policy from './access-policy.json'
import {
  canAccess,
  canVisit,
  hasRole,
  homePath,
  rolesFromProfile,
  trustedOrganizationIds,
} from './permissions'
import type { Role } from './permissions'

const principal = (...roles: Role[]) => ({ roles })

describe('production dashboard access', () => {
  it('follows access to the orders list', () => {
    for (const role of ['production', 'manager', 'admin'] as const) {
      expect(canVisit(principal(role), '/production')).toBe(
        canVisit(principal(role), '/orders'),
      )
    }
    expect(canVisit(principal('production'), '/production')).toBe(true)
    expect(canVisit(principal('inventory'), '/production')).toBe(
      canAccess(principal('inventory'), 'GET', '/orders'),
    )
  })
})

describe('notification attention access', () => {
  it('permits sales staff and operational managers without granting production or inventory access', () => {
    for (const role of ['sales', 'manager', 'admin'] as const) {
      expect(canVisit(principal(role), '/notifications')).toBe(true)
      expect(canAccess(principal(role), 'GET', '/notifications/summary')).toBe(
        true,
      )
    }
    for (const role of ['production', 'inventory'] as const) {
      expect(canVisit(principal(role), '/notifications')).toBe(false)
      expect(canAccess(principal(role), 'GET', '/notifications/summary')).toBe(
        false,
      )
    }
  })
})

describe('Zitadel roles', () => {
  it('accepts only explicit project and organization grants', () => {
    const profile = {
      groups: ['admin'],
      'urn:zitadel:iam:org:project:roles': { admin: { org: 'domain' } },
      'urn:zitadel:iam:org:project:other:roles': { admin: { org: 'domain' } },
      'urn:zitadel:iam:org:project:app:roles': {
        sales: { org: 'domain' },
        admin: { other: 'domain' },
        production: ['org'],
      },
    }
    expect(rolesFromProfile(profile, 'app', 'org')).toEqual(['sales'])
    expect(rolesFromProfile(profile, 'missing', 'org')).toEqual([])
    expect(rolesFromProfile(profile, 'app', 'wrong-org')).toEqual([])
    expect(rolesFromProfile(undefined, 'app', 'org')).toEqual([])
  })
})

describe('external project role assignments', () => {
  const profile = {
    'urn:zitadel:iam:org:project:app:roles': {
      sales: { org: 'primary.example', ext: 'external.example' },
      production: { ext: 'external.example', second: 'second.example' },
      admin: { untrusted: 'unknown.example' },
      manager: { ext: 42 },
      inventory: ['ext'],
      unknown: { ext: 'external.example' },
    },
    'urn:zitadel:iam:org:project:other:roles': {
      admin: { ext: 'external.example' },
    },
    'urn:zitadel:iam:org:project:roles': { admin: { ext: 'external.example' } },
  }
  it('normalizes the allowlist without removing the primary organization', () => {
    expect(
      trustedOrganizationIds(' org ', ' , ext, org, ext, second , ,'),
    ).toEqual(['org', 'ext', 'second'])
    expect(trustedOrganizationIds('org', ' , , ')).toEqual(['org'])
  })
  it('requires opt-in and unions local and trusted external grants without duplicates', () => {
    expect(rolesFromProfile(profile, 'app', 'org', '')).toEqual(['sales'])
    expect(
      rolesFromProfile(profile, 'app', 'org', ' ext, second, ext, ,'),
    ).toEqual(['sales', 'production'])
    expect(rolesFromProfile(profile, 'app', 'org', '*')).toEqual(['sales'])
  })
  it('ignores untrusted organizations, unrelated projects, and malformed grants', () => {
    expect(rolesFromProfile(profile, 'missing', 'org', 'ext')).toEqual([])
    expect(rolesFromProfile(profile, 'app', 'org', 'ext')).not.toContain(
      'admin',
    )
    expect(rolesFromProfile(profile, 'app', 'org', 'ext')).not.toContain(
      'manager',
    )
    expect(rolesFromProfile(profile, 'app', 'org', 'ext')).not.toContain(
      'inventory',
    )
    expect(rolesFromProfile(profile, 'app', '', 'ext')).toEqual([])
  })
  it('keeps the existing endpoint and form permissions for an externally assigned role', () => {
    const externalOnly = {
      'urn:zitadel:iam:org:project:app:roles': {
        production: { ext: 'external.example' },
      },
    }
    const user = { roles: rolesFromProfile(externalOnly, 'app', 'org', 'ext') }
    expect(canAccess(user, 'POST', '/orders/1/stages/2')).toBe(true)
    expect(canAccess(user, 'GET', '/locations')).toBe(true)
    expect(canAccess(user, 'POST', '/invoices')).toBe(false)
    expect(canVisit(user, '/locations/new')).toBe(false)
  })
})

describe('role policy', () => {
  it('allows only managers and admins to configure automatic WhatsApp replies', () => {
    for (const method of ['GET', 'PUT']) {
      for (const role of ['manager', 'admin'] as const)
        expect(
          canAccess(principal(role), method, '/notifications/auto-reply'),
        ).toBe(true)
      for (const role of ['sales', 'production', 'inventory'] as const)
        expect(
          canAccess(principal(role), method, '/notifications/auto-reply'),
        ).toBe(false)
    }
    for (const role of ['manager', 'admin'] as const)
      expect(
        canAccess(principal(role), 'POST', '/notifications/auto-reply/disable'),
      ).toBe(true)
    for (const role of ['sales', 'production', 'inventory'] as const)
      expect(
        canAccess(principal(role), 'POST', '/notifications/auto-reply/disable'),
      ).toBe(false)
  })
  it('allows only managers and admins to replace a stored-value card', () => {
    for (const role of ['manager', 'admin'] as const)
      expect(
        canAccess(principal(role), 'POST', '/gift-cards/card-1/replace'),
      ).toBe(true)
    for (const role of ['sales', 'production', 'inventory'] as const)
      expect(
        canAccess(principal(role), 'POST', '/gift-cards/card-1/replace'),
      ).toBe(false)
  })
  it('keeps operational roles independent and overrides explicit', () => {
    expect(hasRole(principal('sales'), 'production')).toBe(false)
    expect(hasRole(principal('inventory', 'production'), 'production')).toBe(
      true,
    )
    expect(hasRole(principal('manager'), 'admin')).toBe(false)
    expect(hasRole(principal('admin'), 'inventory')).toBe(true)
    expect(canAccess(principal('manager'), 'POST', '/locations')).toBe(false)
    expect(canAccess(principal('admin'), 'POST', '/unknown')).toBe(false)
    expect(canAccess(null, 'GET', '/me/preferences')).toBe(false)
    expect(canAccess(principal(), 'PUT', '/me/preferences')).toBe(true)
    expect(
      canAccess(principal('sales'), 'HEAD', '/api/customers?search=test'),
    ).toBe(true)
    expect(canAccess(principal('sales'), 'POST', '/orders/1/stages/2')).toBe(
      false,
    )
  })
  it('covers every protected backend method and route', () => {
    const features = resolve(process.cwd(), '../backend/src/features')
    const endpoints: string[] = []
    for (const feature of readdirSync(features, { withFileTypes: true })) {
      if (!feature.isDirectory()) continue
      let source: string
      try {
        source = readFileSync(`${features}/${feature.name}/routes.rs`, 'utf8')
      } catch {
        continue
      }
      for (const match of source.matchAll(
        /\.route\(\s*"([^"]+)"\s*,([\s\S]*?)(?=\.route\(|$)/g,
      )) {
        const [, path, body] = match
        if (
          path === '/design-options/:id/image' ||
          path === '/webhooks/whatsapp'
        )
          continue
        for (const method of body.matchAll(/\b(get|post|put|patch|delete)\(/g))
          endpoints.push(`${method[1].toUpperCase()} ${path}`)
      }
    }
    const rules = policy.map(({ method, path }) => `${method} ${path}`)
    expect(new Set(rules).size).toBe(rules.length)
    expect(endpoints.sort()).toEqual(rules.sort())
  })
  it.each([
    [
      'sales',
      'GET',
      [
        '/customers',
        '/customers/1',
        '/materials',
        '/materials/1',
        '/products',
        '/products/1',
        '/locations',
        '/design-options',
        '/pricing',
        '/branch-closing',
        '/branch-closing/status',
        '/gift-cards/by-code/CODE',
        '/me/preferences',
        '/invoices/1/edit',
        '/invoices/1/document',
        '/users',
      ],
    ],
    [
      'sales',
      'POST',
      [
        '/invoices',
        '/customers',
        '/invoices/1/payments',
        '/invoices/1/collect',
        '/branch-closing/openings',
        '/branch-closing/expenses',
        '/branch-closing/closures',
        '/gift-cards',
        '/gift-cards/1/send',
        '/invoices/1/notifications',
        '/repairs',
      ],
    ],
    [
      'production',
      'GET',
      [
        '/orders',
        '/orders/1',
        '/materials',
        '/locations',
        '/design-options',
        '/order-stages',
        '/customers/1',
        '/users',
        '/me/preferences',
        '/repairs',
      ],
    ],
    ['production', 'POST', ['/orders/1/stages/2', '/orders/1/ready']],
    [
      'inventory',
      'GET',
      [
        '/materials',
        '/materials/1',
        '/products',
        '/products/1',
        '/locations',
        '/me/preferences',
      ],
    ],
    [
      'inventory',
      'POST',
      [
        '/materials',
        '/materials/1/stock',
        '/materials/1/stock/remove',
        '/materials/1/stock/transfer',
        '/products',
        '/products/1/stock',
      ],
    ],
    [
      'manager',
      'GET',
      [
        '/invoices/1',
        '/orders/1',
        '/invoices/1/returns',
        '/orders/1/cancel',
        '/locations',
        '/users',
      ],
    ],
    [
      'manager',
      'POST',
      [
        '/invoices/1/returns',
        '/invoices/1/refunds',
        '/orders/1/cancel',
        '/orders/1/reopen',
        '/orders/1/undo-collection',
        '/branch-closing/openings/1/corrections',
        '/branch-closing/expenses/1/void',
        '/branch-closing/closures/1/reopen',
        '/design-options',
      ],
    ],
    ['admin', 'POST', ['/locations', '/design-options', '/order-stages']],
  ] as const)('allows %s form dependencies for %s', (role, method, paths) => {
    for (const path of paths)
      expect(canAccess(principal(role), method, path), path).toBe(true)
  })
  it('guards direct form navigation and chooses an accessible home', () => {
    expect(canVisit(principal('sales'), '/locations/new')).toBe(false)
    expect(canVisit(principal('sales'), '/products/1/edit')).toBe(false)
    expect(canVisit(principal('production'), '/invoices/new')).toBe(false)
    expect(canVisit(principal('inventory'), '/products/new')).toBe(true)
    expect(canVisit(principal('manager'), '/design-options/new')).toBe(true)
    expect(canVisit(principal('manager'), '/design-options/1/edit')).toBe(true)
    expect(canVisit(principal('sales'), '/design-options/new')).toBe(false)
    expect(canVisit(principal('manager'), '/order-stages/new')).toBe(false)
    expect(canVisit(principal('manager'), '/design-options/arrange')).toBe(true)
    expect(canVisit(principal('sales'), '/design-options/arrange')).toBe(false)
    expect(canVisit(principal('sales'), '/users')).toBe(false)
    expect(homePath(principal('production'))).toBe('/orders')
    expect(homePath(principal('inventory'))).toBe('/inventory')
  })

  it('keeps stock history to inventory staff', () => {
    for (const path of ['/stock-movements']) {
      expect(canVisit(principal('inventory'), path)).toBe(true)
      expect(canVisit(principal('manager'), path)).toBe(true)
      expect(canVisit(principal('sales'), path)).toBe(false)
      expect(canVisit(principal('production'), path)).toBe(false)
    }
    expect(
      canAccess(principal('inventory'), 'PUT', '/materials/m1/reorder-levels'),
    ).toBe(true)
    expect(
      canAccess(principal('sales'), 'PUT', '/products/p1/reorder-levels'),
    ).toBe(false)
  })

  it('keeps stocktakes to inventory staff', () => {
    for (const path of ['/stocktakes', '/stocktakes/st-1']) {
      expect(canVisit(principal('inventory'), path)).toBe(true)
      expect(canVisit(principal('manager'), path)).toBe(true)
      expect(canVisit(principal('admin'), path)).toBe(true)
      expect(canVisit(principal('sales'), path)).toBe(false)
      expect(canVisit(principal('production'), path)).toBe(false)
    }
    for (const [method, path] of [
      ['POST', '/stocktakes'],
      ['GET', '/stocktakes/st-1/items'],
      ['PUT', '/stocktakes/st-1/lines'],
      ['DELETE', '/stocktakes/st-1/lines/material/m1'],
      ['POST', '/stocktakes/st-1/confirm'],
      ['POST', '/stocktakes/st-1/abandon'],
    ]) {
      expect(canAccess(principal('inventory'), method, path)).toBe(true)
      expect(canAccess(principal('sales'), method, path)).toBe(false)
    }
  })
})

describe('branch closing', () => {
  it('leaves undoing and settings to managers', () => {
    for (const [method, path] of [
      ['PATCH', '/branch-closing/settings'],
      ['POST', '/branch-closing/openings/1/corrections'],
      ['POST', '/branch-closing/expenses/1/void'],
      ['POST', '/branch-closing/closures/1/reopen'],
    ]) {
      expect(canAccess(principal('sales'), method, path)).toBe(false)
      expect(canAccess(principal('manager'), method, path)).toBe(true)
    }
  })

  it('shows the page to sales staff and managers only', () => {
    expect(canVisit(principal('sales'), '/branch-closing')).toBe(true)
    expect(canVisit(principal('manager'), '/branch-closing')).toBe(true)
    expect(canVisit(principal('production'), '/branch-closing')).toBe(false)
    expect(canVisit(principal('inventory'), '/branch-closing')).toBe(false)
  })
})
