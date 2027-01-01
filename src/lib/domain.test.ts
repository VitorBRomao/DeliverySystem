import { describe, expect, it } from "vitest";
import {
  deliveryFeeCents,
  deliveryPricingFromRates,
  ledgerEffectCents,
  parseMoneyCents,
  parseBankReceipt,
  parseOrderReceipt,
  payableBalanceCents,
  platformConfirmationUrl,
  shiftHours,
  shiftWageCents,
} from "./domain";

describe("regras financeiras", () => {
  it("calcula taxas por região e adicional de elevação", () => {
    expect(deliveryFeeCents("center", false)).toBe(750);
    expect(deliveryFeeCents("industrial", false)).toBe(1200);
    expect(deliveryFeeCents("industrial", true)).toBe(1800);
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
    expect(shiftWageCents(7, 1250)).toBe(8750);
    expect(() => shiftHours("08:00", "08:00")).toThrow();
  });

  it("aplica taxas individuais por entregador mantendo o padrão quando ausente", () => {
    const custom = deliveryPricingFromRates({
      driver_id: "driver-1",
      center_fee_cents: 900,
      industrial_fee_cents: 1400,
      foquete_fee_cents: 1800,
      elevation_surcharge_cents: 700,
      shift_hourly_cents: 1200,
    });
    expect(deliveryFeeCents("center", false, 0, custom)).toBe(900);
    expect(deliveryFeeCents("industrial", true, 0, custom)).toBe(2100);
    expect(deliveryPricingFromRates(null)).toEqual({
      center: 750,
      industrial: 1200,
      foquete: 1600,
      elevationSurcharge: 600,
    });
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
    expect(order.address).toBe("Rua da Praia, 23 - Arraial do Cabo");
    expect(order.reference).toBe("portão verde");
    expect(order.totalCents).toBe(8500);
    expect(order.orderDateTime).toBe("2026-12-28T19:45");
    expect(order.items.map((item) => item.category)).toEqual(["food", "drink", "dessert"]);
  });

  it("interpreta notas 99Food, iFood e própria com endereço Maps, região e localizador", () => {
    const order99 = parseOrderReceipt([
      "Pedido Nº 25",
      "99Food Nº 7",
      "29/12/2026 20:21",
      "Cliente: Patrícia Tinoco",
      "Telefone: (21) 99911-0188",
      "ENDEREÇO PARA ENTREGA:",
      "Rua José Francisco, 296",
      "Ref: Pousada trovão",
      "Praia Grande - Arraial do Cabo",
      "Subtotal R$ 44,90",
      "Total R$ 37,46",
      "FORMAS DE PAGAMENTO",
      "99Food Voucher (PAGO) R$ 8,00",
      "99Food (PAGO) R$ 29,46",
      "PAGO ONLINE",
      "OBSERVAÇÕES",
      "Pedido 99Food Nº 7 / ID: 5764716788268990845",
      "Localizador do pedido: 26483108",
    ].join("\n"));
    expect(order99.platform).toBe("99food");
    expect(order99.phone).toBe("(21) 99911-0188");
    expect(order99.orderLocator).toBe("26483108");
    expect(order99.address).toBe("Rua José Francisco, 296 - Praia Grande - Arraial do Cabo");
    expect(order99.reference).toBe("Pousada trovão");
    expect(order99.zone).toBe("center");
    expect(order99.totalCents).toBe(3746);
    expect(order99.paymentStatus).toBe("paid");
    expect(order99.paymentMethod).toBe("99Food");

    const orderOwn = parseOrderReceipt([
      "Pedido Nº 30",
      "29/12/2026 20:29",
      "Cliente: Bianca cardoso",
      "ENDEREÇO PARA ENTREGA:",
      "4, 173",
      "Ref: Portao branco , muro de pedras",
      "Vila industrial - Arraial do Cabo",
      "Previsão: 21:24 - 21:34",
      "Total R$ 39,00",
      "FORMAS DE PAGAMENTO",
      "Cartão de crédito R$ 39,00",
    ].join("\n"));
    expect(orderOwn.platform).toBe("own");
    expect(orderOwn.orderLocator).toBe("");
    expect(orderOwn.address).toBe("4, 173 - Vila industrial - Arraial do Cabo");
    expect(orderOwn.zone).toBe("industrial");
    expect(orderOwn.paymentMethod).toBe("Cartão de crédito");

    const orderIfood = parseOrderReceipt([
      "Pedido Nº 48",
      "iFood Nº 2221",
      "29/12/2026 21:24",
      "Cliente: Sabrina Silva",
      "ENDEREÇO PARA ENTREGA:",
      "R. Pedro Isaac Bonfim, 40",
      "Praia Grande - Arraial do Cabo",
      "Total R$ 136,04",
      "FORMAS DE PAGAMENTO",
      "iFood (PIX) (PAGO) R$ 136,04",
      "OBSERVAÇÕES",
      "Telefone do cliente: 0800 711 8080 ID: 678",
      "73785",
    ].join("\n"));
    expect(orderIfood.platform).toBe("ifood");
    expect(orderIfood.phone).toBe("0800 711 8080");
    expect(orderIfood.orderLocator).toBe("67873785");
    expect(orderIfood.address).toBe("R. Pedro Isaac Bonfim, 40 - Praia Grande - Arraial do Cabo");
    expect(orderIfood.zone).toBe("center");
    expect(orderIfood.paymentMethod).toBe("PIX");
    expect(platformConfirmationUrl("ifood", orderIfood.orderLocator)).toBe(
      "https://confirmacao-entrega-propria.ifood.com.br/67873785",
    );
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
