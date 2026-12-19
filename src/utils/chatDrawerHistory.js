let pendingRewind = null;

export function rewindChatHistory(count) {
  if (pendingRewind) return;

  pendingRewind = new Promise((resolve) => {
    const finish = () => {
      clearTimeout(fallback);
      window.removeEventListener('popstate', finish);
      resolve();
    };
    const fallback = setTimeout(finish, 500);
    window.addEventListener('popstate', finish);
    window.history.go(-count);
  }).finally(() => {
    pendingRewind = null;
  });
}

export function afterChatHistorySettles(navigate) {
  if (pendingRewind) {
    // Let all popstate handlers finish before starting a new navigation.
    void pendingRewind.then(() => setTimeout(navigate, 0));
  } else {
    navigate();
  }
}
