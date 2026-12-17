"""Entry point for the packaged desktop app."""
import multiprocessing

from bookscan.desktop import main

if __name__ == "__main__":
    multiprocessing.freeze_support()
    main()
