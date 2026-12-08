import { useState, useCallback, useRef } from 'react';
import {
  fetchAddressTransactions as getTransactionsByAddress,
  fetchTransactionDetailsBatch,
} from '../utils/api';
import { formatSingleTransaction } from '../utils/history';

const TRANSACTIONS_PER_PAGE = 3;

// 分页可能因重组/回退换源而返回已经见过的交易，按 txid 去重。
const appendUniqueHistory = (existing, incoming) => {
  const seen = new Set(existing.map(h => h.tx_hash));
  return [...existing, ...incoming.filter(h => !seen.has(h.tx_hash))];
};

export const useTransactionHistory = (address, pubKey) => {
  const [transactions, setTransactions] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);
  const [hasMore, setHasMore] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const rawTxHistoryCache = useRef([]);
  const nextToken = useRef(null);
  const [loadedCount, setLoadedCount] = useState(0);

  const fetchAndFormatTransactions = async (txids, currentAddress, currentPubKey) => {
    if (txids.length === 0) return [];

    const details = await fetchTransactionDetailsBatch(txids);
    const detailsMap = details.reduce((map, detail) => {
      if (detail) map[detail.txid] = detail;
      return map;
    }, {});

    const combinedTxs = txids.map(txid => {
      const historyInfo = rawTxHistoryCache.current.find(h => h.tx_hash === txid);
      return {
        ...detailsMap[txid],
        blockheight: historyInfo ? historyInfo.height : 0,
        delta: historyInfo ? historyInfo.delta : null,
      };
    });

    const pubKeyHex = currentPubKey ? currentPubKey.toString() : null;

    return combinedTxs.map(tx => formatSingleTransaction(tx, pubKeyHex, currentAddress)).filter(Boolean);
  };

  const fetchHistoryPage = useCallback(
    async token => {
      const page = await getTransactionsByAddress(address, { token });
      rawTxHistoryCache.current = token
        ? appendUniqueHistory(rawTxHistoryCache.current, page.transactions)
        : page.transactions;
      nextToken.current = page.nextToken || null;
      return rawTxHistoryCache.current;
    },
    [address]
  );

  const fetchTransactions = useCallback(async () => {
    if (!address || isLoading) {
      return;
    }

    setIsLoading(true);
    setError(null);
    rawTxHistoryCache.current = [];
    nextToken.current = null;

    try {
      const history = await fetchHistoryPage(null);

      if (history.length === 0) {
        setTransactions([]);
        setHasMore(false);
        return;
      }

      const txidsToFetch = history.slice(0, TRANSACTIONS_PER_PAGE).map(h => h.tx_hash);
      const formatted = await fetchAndFormatTransactions(txidsToFetch, address, pubKey);

      const sorted = formatted.sort((a, b) => b.time - a.time);

      setTransactions(sorted);
      setLoadedCount(txidsToFetch.length);
      setHasMore(txidsToFetch.length < history.length || Boolean(nextToken.current));
    } catch (e) {
      setError(e);
      console.error('Failed to fetch transaction history:', e);
    } finally {
      setIsLoading(false);
    }
  }, [address, pubKey, fetchHistoryPage]);

  const loadMoreTransactions = useCallback(async () => {
    if (!hasMore || isLoadingMore) return;

    setIsLoadingMore(true);
    try {
      const nextOffset = loadedCount;
      let history = rawTxHistoryCache.current;
      let txidsToFetch = history
        .slice(nextOffset, nextOffset + TRANSACTIONS_PER_PAGE)
        .map(h => h.tx_hash);

      // 本地缓存用完：历史是分页的，继续向 provider 要下一页。
      if (txidsToFetch.length === 0 && nextToken.current) {
        history = await fetchHistoryPage(nextToken.current);
        txidsToFetch = history
          .slice(nextOffset, nextOffset + TRANSACTIONS_PER_PAGE)
          .map(h => h.tx_hash);
      }

      if (txidsToFetch.length > 0) {
        const newFormatted = await fetchAndFormatTransactions(txidsToFetch, address, pubKey);

        const combined = [...transactions, ...newFormatted];
        const sorted = combined.sort((a, b) => b.time - a.time);
        const newLoadedCount = loadedCount + txidsToFetch.length;

        setTransactions(sorted);
        setLoadedCount(newLoadedCount);
        setHasMore(newLoadedCount < history.length || Boolean(nextToken.current));
      } else {
        setHasMore(false);
      }
    } catch (e) {
      setError(e);
      console.error('Failed to load more transactions:', e);
    } finally {
      setIsLoadingMore(false);
    }
  }, [
    address,
    pubKey,
    transactions,
    hasMore,
    isLoadingMore,
    loadedCount,
    fetchHistoryPage,
  ]);

  return {
    transactions,
    isLoading,
    error,
    hasMore,
    isLoadingMore,
    fetchTransactions,
    loadMoreTransactions,
  };
};
