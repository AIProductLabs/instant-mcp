package main
import ("context";"log";"net";"strings";"time"
 "google.golang.org/grpc";"google.golang.org/grpc/codes";"google.golang.org/grpc/status";"google.golang.org/grpc/metadata";"google.golang.org/grpc/reflection"
 _ "google.golang.org/grpc/encoding/gzip"
 pb "proto.test/shop")
type s struct{ pb.UnimplementedOrderServiceServer }
func (s) GetOrder(c context.Context, r *pb.GetOrderRequest) (*pb.Order, error) {
 switch r.Mode {
 case "missing": return nil, status.Error(codes.NotFound, "no order 7 — café")
 case "slow": select { case <-c.Done(): log.Print("cancelled seen by server"); case <-time.After(20*time.Second): }
 case "big": return &pb.Order{Id: r.Id, Note: make([]byte, 3<<20)}, nil
 case "bomb": grpc.SetSendCompressor(c, "gzip"); return &pb.Order{Id: r.Id, Note: make([]byte, 3<<20)}, nil
 case "headers": grpc.SetTrailer(c, metadata.Pairs("x-big", strings.Repeat("a", 200000)))
 }
 md,_ := metadata.FromIncomingContext(c)
 return &pb.Order{Id: r.Id, Status: pb.Status_STATUS_PAID, Payer:&pb.Order_Person{Person: strings.Join(md.Get("authorization"),"")}, Amounts: map[string]int64{"eur": 9007199254740993}}, nil }
func (s) CreateOrder(c context.Context, o *pb.Order) (*pb.Order, error) { return o, nil }
func main(){ l,e:=net.Listen("tcp","127.0.0.1:50551"); if e!=nil{log.Fatal(e)}; g:=grpc.NewServer(); pb.RegisterOrderServiceServer(g,s{}); reflection.Register(g); log.Fatal(g.Serve(l)) }
