
function getBasePricePerPage(academicLevel) {
  const level = academicLevel?.toLowerCase().trim();

  switch (level) {
    case "high school":
    case "highschool":
      return 10;

    case "university":
    case "undergraduate":
      return 12;

    case "masters":
    case "master":
    case "master's":
      return 18;

    default:
      throw new Error("Invalid academic level.");
  }
}

function getDeadlineMultiplier(deadlineHours) {
  if (deadlineHours < 12) {
    return 2.0;
  }

  if (deadlineHours <= 24) {
    return 1.5;
  }

  if (deadlineHours <= 72) {
    return 1.2;
  }

  return 1.0;
}

function calculatePrice(pages, academicLevel, deadlineHours) {
  const numericPages = Number(pages);
  const numericDeadlineHours = Number(deadlineHours);

  if (!Number.isFinite(numericPages) || numericPages <= 0) {
    throw new Error("Pages must be a positive number.");
  }

  if (
    !Number.isFinite(numericDeadlineHours) ||
    numericDeadlineHours <= 0
  ) {
    throw new Error("Deadline hours must be a positive number.");
  }

  const basePricePerPage = getBasePricePerPage(academicLevel);
  const deadlineMultiplier = getDeadlineMultiplier(numericDeadlineHours);
  const pricePerPage = basePricePerPage * deadlineMultiplier;
  const total = numericPages * pricePerPage;

  return {
    basePricePerPage,
    deadlineMultiplier,
    pricePerPage,
    total,
  };
}

module.exports = {
  getBasePricePerPage,
  getDeadlineMultiplier,
  calculatePrice,
};
