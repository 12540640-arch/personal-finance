(function (root, factory) {
  const finance = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = finance;
  }
  root.Finance = finance;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function sum(values) {
    return values.reduce((total, value) => total + value, 0);
  }

  function getReport(transactions, fromDate, toDate) {
    const filtered = transactions.filter((item) =>
      (!fromDate || item.date >= fromDate) &&
      (!toDate || item.date <= toDate)
    );
    const income = sum(filtered.filter((item) => item.type === "income").map((item) => item.amount));
    const expense = sum(filtered.filter((item) => item.type === "expense").map((item) => item.amount));

    function byCategory(type) {
      const totals = new Map();
      filtered.filter((item) => item.type === type).forEach((item) => {
        totals.set(item.category, (totals.get(item.category) || 0) + item.amount);
      });
      return Array.from(totals, ([category, amount]) => ({ category, amount }))
        .sort((a, b) => b.amount - a.amount);
    }

    return { filtered, income, expense, balance: income - expense, incomeCategories: byCategory("income"), expenseCategories: byCategory("expense") };
  }

  function calculateHolding(holding, rateToTwd) {
    const cost = holding.quantity * holding.averageCost;
    const marketValue = holding.quantity * holding.currentPrice;
    const exchangeRate = holding.currency === "TWD" ? 1 : rateToTwd;
    const marketValueTwd = Number.isFinite(exchangeRate) ? marketValue * exchangeRate : null;
    return { cost, marketValue, profitLoss: marketValue - cost, marketValueTwd };
  }

  function calculateNetWorth(cashBalanceTwd, holdings, currencies, liabilities) {
    const stockValueTwd = sum(holdings.map((holding) => holding.marketValueTwd || 0));
    const foreignValueTwd = sum(currencies.map((currency) => currency.amount * currency.rateToTwd));
    const totalAssets = cashBalanceTwd + stockValueTwd + foreignValueTwd;
    const totalLiabilities = sum(liabilities.map((liability) => liability.balanceTwd));
    return {
      cashBalanceTwd,
      stockValueTwd,
      foreignValueTwd,
      totalAssets,
      totalLiabilities,
      netWorth: totalAssets - totalLiabilities
    };
  }

  function calculateInstallment(principal, annualRatePercent, months) {
    if (!Number.isFinite(principal) || principal <= 0) throw new RangeError("本金必須大於零。");
    if (!Number.isFinite(annualRatePercent) || annualRatePercent < 0) throw new RangeError("年利率不得小於零。");
    if (!Number.isInteger(months) || months <= 0) throw new RangeError("期數必須是正整數。");

    const monthlyRate = annualRatePercent / 100 / 12;
    const monthlyPayment = monthlyRate === 0
      ? principal / months
      : principal * monthlyRate * Math.pow(1 + monthlyRate, months) /
        (Math.pow(1 + monthlyRate, months) - 1);
    const totalPayment = monthlyPayment * months;
    return { monthlyPayment, totalPayment, totalInterest: totalPayment - principal };
  }

  return { getReport, calculateHolding, calculateNetWorth, calculateInstallment };
});
