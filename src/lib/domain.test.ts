import { describe, expect, it } from "vitest";
import {
  deliveryFeeCents,
  ledgerEffectCents,
  parseMoneyCents,
  parseBankReceipt,
  parseOrderReceipt,
  payableBalanceCents,
  shiftHours,
  shiftWageCents,
} from "./domain";

describe("regras financeiras", () => {
  it("calcula taxas por região e adicional de elevação", () => {
    expect(deliveryFeeCents("center", false)).toBe(750);
    expect(deliveryFeeCents("industrial", true)).toBe(1350);
    expect(deliveryFeeCents("foquete", false)).toBe(1600);
    expect(deliveryFeeCents("custom", true, 1250)).toBe(1850);
  });

  it("interpreta valores com vírgula brasileira ou ponto decimal sem inflar centavos", () => {
    expect(parseMoneyCents("7,50")).toBe(750);
    expect(parseMoneyCents("7.50")).toBe(750);
    expect(parseMoneyCents("1.234,56")).toBe(123456);
    expect(parseMoneyCents("1.234.56")).toBeNull();
  });

  it("calcula turno padrão e turno cruzando a meia-noite", () => {
    expect(shiftHours("17:00", "00:00")).toBe(7);
    expect(shiftHours("22:30", "02:00")).toBe(3.5);
    expect(shiftWageCents(7)).toBe(7000);
    expect(() => shiftHours("08:00", "08:00")).toThrow();
  });

  it("não abate pagamentos do cliente do saldo do entregador", () => {
    expect(ledgerEffectCents({ entry_type: "customer_payment", amount_cents: 9200 })).toBe(0);
    expect(payableBalanceCents([
      { entry_type: "delivery_fee", amount_cents: 750 },
      { entry_type: "shift_wage", amount_cents: 7000 },
      { entry_type: "payment_to_driver", amount_cents: 2000 },
      { entry_type: "adjustment_credit", amount_cents: 2000 },
      { entry_type: "product_consumption", amount_cents: 500 },
      { entry_type: "customer_payment", amount_cents: 9200 },
    ])).toBe(7250);
  });

  it("não considera comprovante bancário pendente como pagamento concluído", () => {
    expect(parseBankReceipt("PIX enviado\nValor: R$ 70,00\nStatus: Pendente").status).toBe("pending");
    expect(parseBankReceipt("Transferência concluída\nValor: R$ 70,00").status).toBe("completed");
  });

  it("extrai endereço em várias linhas e separa itens reconhecidos por categoria", () => {
    const order = parseOrderReceipt([
      "Cliente: Ana",
      "Pedido: 28/12/2026 19:45",
      "Telefone: (22) 99999-1122",
      "ENDEREÇO PARA ENTREGA:",
      "Rua da Praia, 23",
      "Ref: portão verde",
      "Arraial do Cabo",
      "ITENS DO PEDIDO",
      "1 Hambúrguer artesanal",
      "1 Coca-Cola",
      "1 Pudim",
      "Subtotal R$ 80,00",
      "Total R$ 85,00",
    ].join("\n"));
    expect(order.customerName).toBe("Ana");
    expect(order.phone).toContain("99999-1122");
    expect(order.address).toBe("Rua da Praia, 23, Arraial do Cabo");
    expect(order.reference).toBe("portão verde");
    expect(order.totalCents).toBe(8500);
    expect(order.orderDateTime).toBe("2026-12-28T19:45");
    expect(order.items.map((item) => item.category)).toEqual(["food", "drink", "dessert"]);
  });

  it("não inventa campos quando o texto do pedido está ausente", () => {
    expect(parseOrderReceipt("nota sem dados reconhecíveis")).toMatchObject({
      customerName: "",
      phone: "",
      address: "",
      reference: "",
      totalCents: null,
      items: [],
      orderDateTime: null,
    });
  });
});
