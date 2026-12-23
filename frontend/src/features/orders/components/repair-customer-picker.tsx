import { AsyncCombobox } from '@/components/form/async-combobox'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  CUSTOMER_SEARCH_FIELDS,
  CUSTOMER_SEARCH_PLACEHOLDER,
  customerOptionLabel,
} from '@/features/customers/lib/customer-picker'
import type { Customer } from '@/features/customers/types/customers'
import type { SoldProductCustomer } from '../types/orders'

export interface RepairCustomer {
  id: string
  name: string
  mobileNo: string
}

/**
 * Who a premade item's repair is for, when its sale doesn't say: one of the
 * people the sale names, or any customer when it was a walk-in.
 */
export function RepairCustomerPicker({
  choices,
  value,
  onChange,
  disabled,
}: {
  choices: SoldProductCustomer[]
  value: RepairCustomer | null
  onChange: (customer: RepairCustomer | null) => void
  disabled?: boolean
}) {
  return (
    <div className="space-y-2">
      <Label htmlFor="repair-customer">Customer</Label>
      {choices.length > 0 ? (
        <Select
          items={choices.map((c) => ({ value: c.customerId, label: c.name }))}
          value={value?.id ?? null}
          disabled={disabled}
          onValueChange={(id) => {
            const choice = choices.find((c) => c.customerId === id)
            onChange(
              choice
                ? {
                    id: choice.customerId,
                    name: choice.name,
                    mobileNo: choice.mobileNo,
                  }
                : null,
            )
          }}
        >
          <SelectTrigger id="repair-customer" className="w-full">
            <SelectValue placeholder="Whose item is it?" />
          </SelectTrigger>
          <SelectContent>
            {choices.map((c) => (
              <SelectItem key={c.customerId} value={c.customerId}>
                {c.name} · {c.mobileNo}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <AsyncCombobox<Customer>
          id="repair-customer"
          endpoint="/customers"
          queryKey="repair-customer"
          searchField={CUSTOMER_SEARCH_FIELDS}
          toOption={(customer) => ({
            value: customer.id,
            label: customerOptionLabel(customer),
          })}
          value={value?.id ?? null}
          onValueChange={(id) => {
            if (!id) onChange(null)
          }}
          onSelectRow={(row) => {
            if (row)
              onChange({ id: row.id, name: row.name, mobileNo: row.mobileNo })
          }}
          disabled={disabled}
          placeholder={CUSTOMER_SEARCH_PLACEHOLDER}
          emptyMessage="No customers found."
        />
      )}
      <p className="text-xs text-muted-foreground">
        {disabled
          ? 'Remove the other garments to change the customer.'
          : choices.length > 0
            ? 'This sale names several customers.'
            : 'This was a walk-in sale. The repair needs a customer to bill and notify; add new ones on the Customers page first.'}
      </p>
    </div>
  )
}
