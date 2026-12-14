/**
 * Protected sales: admission queues, queue entries, the randomized draw and database-backed
 * admissions (docs/fairness-model.md §4-§5). Never calls the booking package; booking calls
 * these services inside its own transactions, so admission and seat state commit together.
 */
package com.moviebooking.admission;
