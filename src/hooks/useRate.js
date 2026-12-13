import { useState, useEffect, useCallback } from 'react';
import { getExchangeRate, getCachedExchangeRate, isExchangeRateCacheFresh } from '../utils/api';

export const useRate = () => {
  // 先用缓存里的汇率（过期的也先用，见下方 stale-while-revalidate），首屏不因网络卡住。
  const [rate, setRate] = useState(() => getCachedExchangeRate()?.rate ?? null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);

  const fetchRate = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await getExchangeRate();
      if (data && data.rate) {
        setRate(parseFloat(data.rate));
      } else {
        throw new Error('Invalid rate data from API');
      }
    } catch (e) {
      setError(e);
      console.error('Failed to fetch exchange rate:', e);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    // 缓存还新鲜就不打扰网络；过期或没有缓存才刷新（旧值已经显示在 rate 里）。
    if (!isExchangeRateCacheFresh()) {
      fetchRate();
    }
  }, [fetchRate]);

  return { rate, isLoading, error, refreshRate: fetchRate };
};
