import type { Employee, Payment, Project } from './types'

export const project = (overrides: Partial<Project> = {}): Project => ({
  id: '1',
  name: 'Acme',
  type: 'business',
  currency: 'EUR',
  initialCash: 10000,
  description: null,
  createdAt: '2026-01-01T00:00:00Z',
  ...overrides
})

let seq = 0
export const pay = (overrides: Partial<Payment> = {}): Payment => ({
  id: `p${++seq}`,
  projectId: '1',
  direction: 'expense',
  vendor: 'Vendor',
  amount: 100,
  type: 'one-time',
  category: 'SaaS',
  date: null,
  billingDay: null,
  note: null,
  deletedAt: null,
  history: [],
  createdAt: '2026-01-01T00:00:00Z',
  ...overrides
})

export const emp = (overrides: Partial<Employee> = {}): Employee => ({
  id: `e${++seq}`,
  projectId: '1',
  name: 'Ann',
  salary: 1000,
  deletedAt: null,
  history: [],
  createdAt: '2026-01-01T00:00:00Z',
  ...overrides
})
