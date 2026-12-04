CXX := g++
CXXFLAGS := -std=c++1z -O2 -Wall -Wextra -Iinclude
LDFLAGS := -static -static-libgcc -static-libstdc++ -lshell32

TARGET := build/syncflow_engine.exe
SRCS := src/main.cpp src/fs_ops.cpp src/sha256.cpp src/scanner.cpp src/analyzer.cpp src/synchronizer.cpp

all: $(TARGET)

$(TARGET): $(SRCS)
	@if not exist build mkdir build
	$(CXX) $(CXXFLAGS) $(SRCS) -o $(TARGET) $(LDFLAGS)

clean:
	@if exist build\syncflow_engine.exe del /Q build\syncflow_engine.exe
